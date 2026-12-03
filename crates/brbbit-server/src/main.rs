//! Runs the server.
//!
//! - `PORT`: the port to listen on, 8787 without it.
//! - `BRBBIT_ADDRESS_HEADER`: the header in which the proxy in front of the
//!   server names the address a request came from (`x-real-ip` on Railway).
//!   Leave it unset where requests reach the server directly.

use std::net::SocketAddr;
use std::time::Duration;

use axum::http::HeaderName;
use brbbit_server::http::{app, Server, Settings};

/// How often the rooms nobody asks about are dropped.
const SWEEP_EVERY: Duration = Duration::from_secs(30);

/// How often the server says how busy it is. Counts only: never an address,
/// a code or a key.
const REPORT_EVERY: u32 = 20;

/// Resolves when the server is asked to stop: Ctrl+C, or the SIGTERM a host
/// sends before it replaces a deployment.
async fn asked_to_stop() {
    let interrupt = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};

        match signal(SignalKind::terminate()) {
            Ok(mut terminate) => tokio::select! {
                _ = interrupt => {}
                _ = terminate.recv() => {}
            },
            Err(_) => {
                let _ = interrupt.await;
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = interrupt.await;
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port: u16 = match std::env::var("PORT") {
        Ok(port) => port.parse()?,
        Err(_) => 8787,
    };
    let address_header = match std::env::var("BRBBIT_ADDRESS_HEADER") {
        Ok(name) if !name.is_empty() => Some(name.to_lowercase().parse::<HeaderName>()?),
        _ => None,
    };
    let behind = address_header
        .as_ref()
        .map_or("directly".to_owned(), |header| {
            format!("behind a proxy ({header})")
        });

    let server = Server::new(Settings {
        address_header,
        ..Settings::default()
    });

    let sweeper = server.clone();
    tokio::spawn(async move {
        let mut every = tokio::time::interval(SWEEP_EVERY);
        let mut sweeps = 0;
        loop {
            every.tick().await;
            sweeper.sweep();
            sweeps += 1;
            if sweeps % REPORT_EVERY == 0 {
                let (rooms, addresses) = sweeper.counts();
                println!("{rooms} rooms open, {addresses} addresses active");
            }
        }
    });

    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port))).await?;
    println!("BRBbit's server listens on port {port}, reached {behind}");

    axum::serve(
        listener,
        app(server).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(asked_to_stop())
    .await?;

    Ok(())
}
