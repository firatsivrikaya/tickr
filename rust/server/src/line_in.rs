//! The way in for AI clients: a socket in the file system on Linux and a Mac. Windows' has none that Rust reaches, so there it is
//! a port on this computer alone, which a file only this person can read tells of along with a word that has to be said first.

use std::io;
use std::path::Path;

#[cfg(unix)]
mod own {
    use super::{Path, io};
    use std::os::unix::net::UnixListener;
    pub use std::os::unix::net::UnixStream as Socket;

    pub struct Listener(UnixListener);

    pub fn connect(path: &Path) -> io::Result<Socket> {
        Socket::connect(path)
    }

    impl Listener {
        pub fn open(path: &Path) -> io::Result<Listener> {
            let _ = std::fs::remove_file(path);
            // Made under another name first, so that it is never there for others to open.
            let beside = path.with_extension("new");
            let _ = std::fs::remove_file(&beside);
            let listener = UnixListener::bind(&beside)?;
            tickr_base::system::make_private(&beside)?;
            std::fs::rename(&beside, path)?;
            Ok(Listener(listener))
        }

        pub fn next(&self) -> io::Result<Socket> {
            self.0.accept().map(|(socket, _)| socket)
        }
    }
}

#[cfg(not(unix))]
mod own {
    use super::{Path, io};
    use aws_lc_rs::rand::{SecureRandom, SystemRandom};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    pub use std::net::TcpStream as Socket;
    use std::time::Duration;

    const LONG: usize = 32;
    const PATIENCE: Duration = Duration::from_secs(2);

    pub struct Listener(TcpListener, String);

    pub fn connect(path: &Path) -> io::Result<Socket> {
        let told = std::fs::read_to_string(path)?;
        let (port, word) = told.split_once(' ').ok_or(io::ErrorKind::InvalidData)?;
        let port: u16 = port.parse().map_err(|_| io::ErrorKind::InvalidData)?;
        let mut socket = Socket::connect(("127.0.0.1", port))?;
        socket.write_all(word.as_bytes())?;
        Ok(socket)
    }

    impl Listener {
        pub fn open(path: &Path) -> io::Result<Listener> {
            let listener = TcpListener::bind(("127.0.0.1", 0))?;
            let mut random = [0; LONG / 2];
            SystemRandom::new().fill(&mut random).map_err(|_| io::Error::other("no random numbers"))?;
            let word: String = random.iter().map(|b| format!("{b:02x}")).collect();
            crate::file::replace(path, &format!("{} {word}", listener.local_addr()?.port()), true)?;
            Ok(Listener(listener, word))
        }

        pub fn next(&self) -> io::Result<Socket> {
            let (mut socket, _) = self.0.accept()?;
            let mut said = [0; LONG];
            socket.set_read_timeout(Some(PATIENCE))?;
            socket.read_exact(&mut said)?;
            socket.set_read_timeout(None)?;
            if said == self.1.as_bytes() { Ok(socket) } else { Err(io::ErrorKind::PermissionDenied.into()) }
        }
    }
}

pub use own::{Listener, Socket, connect};
