//! HTTP both ways, WebSockets and event streams, over plain sockets or TLS. Calls block: what waits has a thread.

pub mod client;
pub mod deflate;
pub mod encode;
pub mod events;
pub mod server;
mod stream;
pub mod url;
pub mod websocket;
