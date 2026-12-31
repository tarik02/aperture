//! What a session needs of the system, for a program that runs on Bun or Node: WebRTC, which
//! receives video and sound here and sends on data channels, and a clipboard with more than text.

mod clipboard;
mod frames;
mod peers;
mod pixels;
