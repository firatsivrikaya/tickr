use crate::url::Url;
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, ClientConnection, RootCertStore, StreamOwned};
use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

/// Trusts what the system trusts.
static TLS: LazyLock<Arc<ClientConfig>> = LazyLock::new(|| {
    let mut roots = RootCertStore::empty();
    roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("it speaks the default versions");
    Arc::new(config.with_root_certificates(roots).with_no_client_auth())
});

/// A connection to another machine.
pub enum Stream {
    Plain(TcpStream),
    Tls(Box<StreamOwned<ClientConnection, TcpStream>>),
}

/// For tests: a server that answers for every other, each under a folder of its name.
static STAND_IN: LazyLock<Option<Url>> = LazyLock::new(|| Url::parse(&std::env::var("TICKR_UPSTREAM").ok()?));

/// Where a request really goes.
pub fn route(url: Url) -> Url {
    match &*STAND_IN {
        Some(to) if !matches!(url.host.as_str(), "localhost" | "127.0.0.1" | "::1") => {
            Url { path: format!("/{}{}", url.host, url.path), ..to.clone() }
        }
        _ => url,
    }
}

impl Stream {
    pub fn connect(url: &Url, wait: Duration) -> io::Result<Stream> {
        let host = if url.host.contains(':') { format!("[{}]", url.host) } else { url.host.clone() };
        let address = format!("{host}:{}", url.port);
        let mut failed = io::Error::new(io::ErrorKind::NotFound, "no address found");
        for address in address.to_socket_addrs()? {
            match TcpStream::connect_timeout(&address, wait) {
                Ok(socket) => {
                    socket.set_nodelay(true)?;
                    socket.set_read_timeout(Some(wait))?;
                    socket.set_write_timeout(Some(wait))?;
                    return if url.secure { Stream::secured(url, socket) } else { Ok(Stream::Plain(socket)) };
                }
                Err(e) => failed = e,
            }
        }
        Err(failed)
    }

    fn secured(url: &Url, socket: TcpStream) -> io::Result<Stream> {
        let name = ServerName::try_from(url.host.clone()).map_err(io::Error::other)?;
        let session = ClientConnection::new(TLS.clone(), name).map_err(io::Error::other)?;
        Ok(Stream::Tls(Box::new(StreamOwned::new(session, socket))))
    }

    pub fn socket(&self) -> &TcpStream {
        match self {
            Stream::Plain(s) => s,
            Stream::Tls(s) => &s.sock,
        }
    }
}

impl Read for Stream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self {
            Stream::Plain(s) => s.read(buf),
            Stream::Tls(s) => s.read(buf),
        }
    }
}

impl Write for Stream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self {
            Stream::Plain(s) => s.write(buf),
            Stream::Tls(s) => s.write(buf),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self {
            Stream::Plain(s) => s.flush(),
            Stream::Tls(s) => s.flush(),
        }
    }
}
