//! tickr's server: it holds the keys, shares one connection among everything that watches, and evaluates alerts around
//! the clock.

pub mod actor;
pub mod companies;
pub mod config;
pub mod cot;
pub mod daily;
pub mod file;
pub mod funds;
pub mod istanbul;
pub mod paper;
pub mod prices;
pub mod push;
mod scores;
pub mod settings;
pub mod trades;
pub mod treasury;
pub mod web;
pub mod wire;
