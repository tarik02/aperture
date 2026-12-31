use browse_core::NetworkEvent;
use tokio::{net::UnixStream, sync::broadcast};
use tokio_tungstenite::tungstenite::protocol::Role;

use super::super::{Events, Provisional, Socket};
use super::*;

fn created(target: &str, provisional: bool) -> Value {
    json!({"method":"Target.targetCreated","params":{"targetInfo":{
        "targetId":target,"type":"page","isProvisional":provisional
    }}})
}

async fn connection() -> (Connection, UnixStream) {
    let (stream, peer) = UnixStream::pair().unwrap();
    let socket = Socket::from_raw_socket(stream, Role::Client, None).await;
    let events = Arc::new(Events {
        pages: broadcast::Sender::new(8),
        console: broadcast::Sender::new(8),
        network: broadcast::Sender::new(8),
    });
    let wire = Connection::new("old".into(), created("old", false), socket, events);
    (wire, peer)
}

async fn join(
    wire: &mut Connection,
    capacity: usize,
) -> anyhow::Result<(mpsc::Sender<Request>, mpsc::Receiver<String>)> {
    let (commands, incoming) = mpsc::channel(1);
    let (outgoing, answers) = mpsc::channel(capacity);
    wire.join(Frontend::new(Arc::default(), incoming, outgoing))
        .await?;
    Ok((commands, answers))
}

#[tokio::test]
async fn only_committed_provisional_events_reach_mcp() -> anyhow::Result<()> {
    let (mut wire, _peer) = connection().await;
    let _ui = join(&mut wire, 16).await?;
    let mut network = wire.events.network.subscribe();
    let finished = json!({"method":"Network.loadingFinished","params":{"requestId":"req"}});
    for target in ["aborted", "next"] {
        wire.packet(created(target, true)).await?;
        wire.packet(dispatch(target, &finished)).await?;
    }
    wire.packet(json!({"method":"Target.targetDestroyed","params":{"targetId":"aborted"}}))
        .await?;
    assert_eq!(wire.provisional.messages.len(), 1);

    assert!(!wire.share("next", "Runtime.enable"));
    let frame = json!({"method":"Page.frameNavigated","params":{
        "frame":{"id":"root","loaderId":"new"}
    }});
    let context = json!({"method":"Runtime.executionContextCreated","params":{"context":{
        "id":7,"type":"user","name":"aperture","frameId":"root"
    }}});
    wire.packet(dispatch("next", &frame)).await?;
    wire.packet(dispatch("next", &context)).await?;
    assert!(wire.state.borrow().contexts.is_empty());
    assert!(network.try_recv().is_err());

    wire.packet(
        json!({"method":"Target.didCommitProvisionalTarget","params":{
            "oldTargetId":"old","newTargetId":"next"
        }}),
    )
    .await?;
    assert_eq!(wire.state.borrow().probe().unwrap().1, 7);
    assert!(
        matches!(network.try_recv()?, NetworkEvent::Finished { id, .. } if id.as_str() == "next:req")
    );
    assert!(network.try_recv().is_err());
    assert!(wire.provisional.messages.is_empty());
    Ok(())
}

#[test]
fn provisional_buffer_evicts_oldest_and_drains_by_target_in_order() {
    let mut buffer = Provisional::default();
    buffer.push("a", "old");
    for _ in 0..511 {
        buffer.push("b", "other");
    }
    buffer.push("a", "first");
    buffer.push("a", "second");
    assert_eq!(buffer.take("a"), ["first", "second"]);
    assert_eq!(buffer.messages.len(), 510);

    let full = "x".repeat(4 * 1024 * 1024 - 1);
    buffer.push("c", &full);
    buffer.push("oversized", &full);
    assert!(buffer.take("b").is_empty());
    assert_eq!(buffer.take("c"), [full]);
    assert_eq!(buffer.bytes, 0);
}

#[tokio::test]
async fn only_a_live_inspector_blocks_reconnect() -> anyhow::Result<()> {
    let (mut wire, _peer) = connection().await;
    let first = join(&mut wire, 1).await?;
    let (_, mut busy) = join(&mut wire, 1).await?;
    assert_eq!(busy.try_recv()?, "busy");
    drop(first);
    let (_commands, retry) = join(&mut wire, 1).await?;
    assert!(!retry.is_closed());

    // The target announcement still fills the retry's queue.
    wire.packet(dispatch("old", &json!({"method":"DOM.documentUpdated"})))
        .await?;
    let (_, mut replacement) = join(&mut wire, 1).await?;
    assert_eq!(replacement.try_recv()?, created("old", false).to_string());
    assert!(retry.is_closed());
    Ok(())
}
