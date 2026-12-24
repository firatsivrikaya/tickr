use crate::file::JsonFile;
use crate::web::{Reply, ok, refuse, wrong_method};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tickr_base::date::Time;
use tickr_base::json::Json;
use tickr_base::object;
use tickr_feed::time::{apart, now};
use tickr_feed::{lock, together};
use tickr_net::client::Request;
use tickr_net::encode::{base64_url, from_base64, random_bytes};
use tickr_net::server::{Answer, Asked};
use tickr_net::url::Url;

const WAIT: Duration = Duration::from_secs(10);
const MAX_SUBSCRIPTIONS: usize = 100;
const MAX_BODY: usize = 16_384;
const TOKEN_SECONDS: i64 = 12 * 3600;

/// The key that shows a push service who is asking (RFC 8292).
pub struct Vapid {
    pair: EcdsaKeyPair,
    pub public: String,
}

impl Vapid {
    /// `secret` is the private number, `point` the public one: both halves after a byte that says so.
    fn of(secret: &[u8], point: &[u8]) -> Option<Vapid> {
        let pair = EcdsaKeyPair::from_private_key_and_public_key(&ECDSA_P256_SHA256_FIXED_SIGNING, secret, point);
        Some(Vapid { pair: pair.ok()?, public: base64_url(point) })
    }

    fn read(saved: &Json) -> Option<Vapid> {
        let key = saved.get("privateJwk");
        let part = |name| from_base64(key.get(name).text()?);
        Vapid::of(&part("d")?, &[&[4][..], &part("x")?, &part("y")?].concat())
    }

    fn create() -> (Vapid, Json) {
        loop {
            // Nearly every number will do. The library says when one doesn't.
            let secret = random_bytes::<32>();
            let pair = EcdsaKeyPair::from_private_key_der(&ECDSA_P256_SHA256_FIXED_SIGNING, &der(&secret));
            let Ok(pair) = pair else {
                continue;
            };
            let point = pair.public_key().as_ref().to_vec();
            let public = base64_url(&point);
            let part = |bytes: &[u8]| base64_url(bytes);
            let key = object! {
                "kty" => "EC", "x" => part(&point[1..33]), "y" => part(&point[33..]), "crv" => "P-256",
                "d" => part(&secret),
            };
            let saved = object! { "publicKey" => public.as_str(), "privateJwk" => key };
            return (Vapid { pair, public }, saved);
        }
    }

    /// A signed note for one push service, good for half a day.
    pub fn token(&self, endpoint: &str, subject: &str, now: Time) -> Option<String> {
        let head = base64_url(object! { "typ" => "JWT", "alg" => "ES256" }.to_string().as_bytes());
        let until = now.div_euclid(1000) + TOKEN_SECONDS;
        let claims = object! { "aud" => Url::parse(endpoint)?.origin(), "exp" => until, "sub" => subject };
        let text = format!("{head}.{}", base64_url(claims.to_string().as_bytes()));
        let signature = self.pair.sign(&SystemRandom::new(), text.as_bytes()).ok()?;
        Some(format!("{text}.{}", base64_url(signature.as_ref())))
    }
}

/// A private number for this curve in the form keys are exchanged in (RFC 5915).
fn der(secret: &[u8; 32]) -> Vec<u8> {
    let curve = [0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07];
    [&[0x30, 0x31, 0x02, 0x01, 0x01, 0x04, 0x20][..], secret, &curve].concat()
}

#[derive(Clone)]
struct Subscription {
    endpoint: String,
    keys: Json,
}

impl Subscription {
    fn read(v: &Json) -> Option<Subscription> {
        let endpoint = v.get("endpoint").text().filter(|e| e.len() <= 2048)?;
        let is_sound = Url::parse(endpoint).is_some_and(|url| url.secure);
        is_sound.then(|| Subscription { endpoint: endpoint.to_string(), keys: v.get("keys").clone() })
    }

    fn json(&self) -> Json {
        let mut out = object! { "endpoint" => self.endpoint.as_str() };
        if !self.keys.is_null() {
            out.set("keys", self.keys.clone());
        }
        out
    }
}

/// Wakes the browsers that asked for it when an alert fires. They fetch what it was themselves.
pub struct Push {
    vapid: Vapid,
    subject: String,
    file: JsonFile,
    subscriptions: Mutex<Vec<Subscription>>,
}

impl Push {
    pub fn new(data: &Path, contact: Option<&str>) -> Arc<Push> {
        let key_file = JsonFile::secret(data, "vapid.json");
        let vapid = key_file.read().and_then(|saved| Vapid::read(&saved)).unwrap_or_else(|| {
            let (vapid, saved) = Vapid::create();
            key_file.write(&saved);
            vapid
        });
        let file = JsonFile::secret(data, "push-subscriptions.json");
        let subscriptions = file.read().unwrap_or_default().list().iter().filter_map(Subscription::read).collect();
        let subject = contact.unwrap_or("mailto:tickr@example.com").to_string();
        Arc::new(Push { vapid, subject, file, subscriptions: Mutex::new(subscriptions) })
    }

    fn change(&self, change: impl FnOnce(&mut Vec<Subscription>)) {
        let mut all = lock(&self.subscriptions);
        change(&mut all);
        self.file.write(&Json::List(all.iter().map(Subscription::json).collect()));
    }

    fn remove(&self, endpoint: &str) {
        self.change(|all| all.retain(|s| s.endpoint != endpoint));
    }

    /// Wakes them all, and gives how many could be reached.
    fn send(&self) -> usize {
        let all = lock(&self.subscriptions).clone();
        let wake = |s: &Subscription| {
            let Some(token) = self.vapid.token(&s.endpoint, &self.subject, now()) else {
                return false;
            };
            let request = Request::post(&s.endpoint, Vec::new())
                .with("Authorization", format!("vapid t={token}, k={}", self.vapid.public))
                .with("TTL", "86400")
                .with("Urgency", "high");
            match request.within(WAIT).send() {
                // It was unsubscribed there.
                Ok(r) if matches!(r.status, 404 | 410) => self.remove(&s.endpoint),
                Ok(r) if r.is_ok() => return true,
                Ok(r) => eprintln!("[push] a push service answered {}", r.status),
                Err(e) => eprintln!("[push] delivery failed: {e}"),
            }
            false
        };
        together(all.iter().map(|s| move || wake(s)).collect()).into_iter().filter(|sent| *sent).count()
    }

    pub fn notify(self: &Arc<Push>) {
        let own = self.clone();
        apart(move || {
            own.send();
        });
    }

    pub fn answer(&self, asked: &mut Asked) -> Reply {
        let route = format!("{} {}", asked.method, asked.path);
        match route.as_str() {
            "GET /api/push/key" => ok(object! { "key" => self.vapid.public.as_str() }),
            "POST /api/push/subscription" | "DELETE /api/push/subscription" => {
                let Some(one) = Subscription::read(&asked.json(MAX_BODY)?) else {
                    return refuse(400, "Invalid push subscription");
                };
                if asked.method == "DELETE" {
                    self.remove(&one.endpoint);
                    return ok(object! { "ok" => true });
                }
                self.change(|all| {
                    all.retain(|s| s.endpoint != one.endpoint);
                    all.push(one);
                    let extra = all.len().saturating_sub(MAX_SUBSCRIPTIONS);
                    all.drain(..extra);
                });
                Ok(Answer::json(201, &object! { "ok" => true }))
            }
            _ if matches!(asked.path.as_str(), "/api/push/key" | "/api/push/subscription") => wrong_method(),
            _ => refuse(404, "Not found"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};

    #[test]
    fn tokens_are_signed_with_the_key_that_is_kept() {
        let (vapid, saved) = Vapid::create();
        let again = Vapid::read(&saved).unwrap();
        assert_eq!((again.public.as_str(), vapid.public.len()), (vapid.public.as_str(), 87));
        let token = again.token("https://push.example/send/abc", "mailto:a@b.c", 1_800_000_000_000).unwrap();
        let (text, signature) = token.rsplit_once('.').unwrap();
        let key = from_base64(&vapid.public).unwrap();
        let key = UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, key);
        assert!(key.verify(text.as_bytes(), &from_base64(signature).unwrap()).is_ok());
        let claims = from_base64(text.split_once('.').unwrap().1).unwrap();
        let claims = String::from_utf8(claims).unwrap();
        assert_eq!(claims, r#"{"aud":"https://push.example","exp":1800043200,"sub":"mailto:a@b.c"}"#);
    }
}
