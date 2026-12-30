use std::{path::PathBuf, sync::Arc, time::Duration};

use aperture_compositor::{Button, Input};
use async_trait::async_trait;
use browse_core::{
    Arg, CallOptions, CaptureDriver, DragDelivery, DragOutcome, DriverError, DriverResult,
    Emulation, Eval, EvictionBudget, FileChooser, FileChooserArm, Frame, FrameId, Image, KeyEvent,
    Modifiers, MouseButton, NavigationId, NetQuiet, NetQuietDisarm, PageEvent, PdfOptions,
    PointerEvent, PointerStep, Realm, Receiver, RemoteRef, Screenshot, TabDriver, Viewport, World,
};
use tokio::{
    sync::broadcast,
    time::{sleep, timeout},
};

use super::{DRAWN_WITHIN, TabSession, evdev_code};

const PIXELS_PER_NOTCH: f64 = 100.0;

pub(super) struct Driver {
    pub inner: Arc<dyn TabDriver>,
    pub tab: Arc<TabSession>,
}

#[async_trait]
impl TabDriver for Driver {
    async fn pointer(&self, event: PointerEvent) -> DriverResult<()> {
        let (actor, tab, _turn) = self.tab.begin().await?;
        let window = self.tab.window().ok_or(DriverError::Stale)?;
        let zoom = self.tab.zoom();
        let pressed = matches!(event, PointerEvent::Down { .. });
        let (input, count) = match event {
            PointerEvent::Move { x, y, .. } => (
                Input::PointerMotion {
                    window,
                    x: x * zoom,
                    y: y * zoom,
                },
                0,
            ),
            PointerEvent::Down {
                x,
                y,
                button,
                click_count,
                ..
            }
            | PointerEvent::Up {
                x,
                y,
                button,
                click_count,
                ..
            } => {
                let button = match button {
                    MouseButton::Left => Button::Left,
                    MouseButton::Right => Button::Right,
                    MouseButton::Middle => Button::Middle,
                    MouseButton::Back => Button::Back,
                    MouseButton::Forward => Button::Forward,
                    MouseButton::None => {
                        return Err(DriverError::Refused("a press needs a button".into()));
                    }
                };
                (
                    Input::PointerButton {
                        window,
                        x: x * zoom,
                        y: y * zoom,
                        button,
                        pressed,
                    },
                    u64::from(click_count),
                )
            }
            PointerEvent::Wheel {
                x,
                y,
                delta_x,
                delta_y,
                ..
            } => (
                Input::PointerScroll {
                    window,
                    x: x * zoom,
                    y: y * zoom,
                    dx: delta_x / PIXELS_PER_NOTCH,
                    dy: delta_y / PIXELS_PER_NOTCH,
                },
                0,
            ),
        };
        self.tab.deliver(actor, tab, input, count).await
    }

    async fn key(&self, event: KeyEvent) -> DriverResult<()> {
        let code = evdev_code(&event.code)
            .ok_or_else(|| DriverError::Refused(format!("unknown key {}", event.code)))?;
        if !event.down
            && self.tab.window().is_none()
            && let Some(actor) = self.tab.actor()
        {
            self.tab.presence.lift(actor, code);
            return Ok(());
        }
        let (actor, tab, _turn) = self.tab.begin().await?;
        let window = self.tab.window().ok_or(DriverError::Stale)?;
        self.tab
            .deliver(
                actor,
                tab,
                Input::Key {
                    window,
                    code,
                    pressed: event.down,
                },
                0,
            )
            .await
    }

    async fn insert_text(&self, text: &str) -> DriverResult<()> {
        let (actor, tab, _turn) = self.tab.begin().await?;
        self.tab.insert_text(actor, tab, text).await?;
        self.tab.settle().await;
        Ok(())
    }

    async fn drag(
        &self,
        from: (f64, f64),
        to: (f64, f64),
        steps: &[PointerStep],
        modifiers: Modifiers,
    ) -> DragDelivery {
        let motion = |x, y| PointerEvent::Move { x, y, modifiers };
        if let Err(err) = self.pointer(motion(from.0, from.1)).await {
            return DragDelivery::NotSent(err);
        }
        let down = PointerEvent::Down {
            x: from.0,
            y: from.1,
            button: MouseButton::Left,
            click_count: 1,
            modifiers,
        };
        if let Err(err) = self.pointer(down).await {
            return DragDelivery::from_press_error(err);
        }
        let delivery = async {
            for step in steps {
                if step.delay_ms > 0.0 {
                    sleep(Duration::from_secs_f64(step.delay_ms / 1000.0)).await;
                }
                self.pointer(motion(step.x, step.y)).await?;
            }
            self.pointer(motion(to.0, to.1)).await?;
            self.pointer(PointerEvent::Up {
                x: to.0,
                y: to.1,
                button: MouseButton::Left,
                click_count: 1,
                modifiers,
            })
            .await
        }
        .await;
        match delivery {
            // The compositor confirms pointer delivery, not an accepted HTML5 drop.
            Ok(()) => DragDelivery::Acked(DragOutcome::NotDraggable),
            Err(err) => DragDelivery::Uncertain {
                err,
                button_may_be_held: true,
            },
        }
    }

    fn events(&self) -> broadcast::Receiver<PageEvent> {
        self.inner.events()
    }

    async fn frames(&self) -> DriverResult<Vec<Frame>> {
        self.inner.frames().await
    }

    async fn navigate(
        &self,
        url: &str,
        referrer: Option<&str>,
    ) -> DriverResult<Option<NavigationId>> {
        crate::native::check_navigation(url)?;
        self.inner.navigate(url, referrer).await
    }

    async fn reload(&self, bypass_cache: bool) -> DriverResult<()> {
        self.inner.reload(bypass_cache).await
    }

    async fn traverse_history(&self, delta: i32) -> DriverResult<bool> {
        self.inner.traverse_history(delta).await
    }

    async fn evaluate(&self, realm: &Realm, expression: &str, opts: CallOptions) -> Eval {
        self.inner.evaluate(realm, expression, opts).await
    }

    async fn call(&self, on: &Receiver, function: &str, args: &[Arg], opts: CallOptions) -> Eval {
        self.inner.call(on, function, args, opts).await
    }

    async fn call_with_timeout(
        &self,
        on: &Receiver,
        function: &str,
        args: &[Arg],
        opts: CallOptions,
        wait: Option<Duration>,
    ) -> Eval {
        self.inner
            .call_with_timeout(on, function, args, opts, wait)
            .await
    }

    async fn release(&self, refs: Vec<RemoteRef>) {
        self.inner.release(refs).await
    }

    async fn adopt(&self, node: &RemoteRef, world: World) -> DriverResult<RemoteRef> {
        self.inner.adopt(node, world).await
    }

    async fn frame_element(&self, frame: &FrameId) -> DriverResult<RemoteRef> {
        self.inner.frame_element(frame).await
    }

    async fn content_frame(&self, node: &RemoteRef) -> DriverResult<Option<FrameId>> {
        self.inner.content_frame(node).await
    }

    async fn set_files(&self, input: &RemoteRef, paths: &[PathBuf]) -> DriverResult<()> {
        self.inner.set_files(input, paths).await
    }

    fn prepare_file_chooser_interception(&self) -> FileChooserArm {
        self.inner.prepare_file_chooser_interception()
    }

    async fn arm_file_chooser_interception(&self, arm: FileChooserArm) -> DriverResult<()> {
        self.inner.arm_file_chooser_interception(arm).await
    }

    async fn disarm_file_chooser_interception(&self, arm: FileChooserArm) {
        self.inner.disarm_file_chooser_interception(arm).await
    }

    async fn take_file_chooser(&self, wait: Duration) -> DriverResult<Option<FileChooser>> {
        self.inner.take_file_chooser(wait).await
    }

    async fn answer_dialog(&self, accept: bool, text: Option<&str>) -> DriverResult<()> {
        self.inner.answer_dialog(accept, text).await
    }

    fn reports_dialogs(&self) -> bool {
        self.inner.reports_dialogs()
    }

    fn attachment(&self) -> u64 {
        self.inner.attachment()
    }

    async fn viewport(&self) -> DriverResult<Viewport> {
        self.inner.viewport().await
    }

    async fn screenshot(&self, shot: Screenshot) -> DriverResult<Image> {
        timeout(DRAWN_WITHIN, self.inner.screenshot(shot))
            .await
            .map_err(|_| DriverError::Timeout(DRAWN_WITHIN))?
    }

    async fn emulate(&self, change: Emulation) -> DriverResult<()> {
        if matches!(&change, Emulation::Viewport(Some(viewport)) if viewport.mobile) {
            return Err(DriverError::Unsupported("mobile emulation"));
        }
        self.inner.emulate(change).await
    }

    async fn interrupt(&self, frame: Option<&FrameId>) -> DriverResult<()> {
        self.inner.interrupt(frame).await
    }

    async fn print_pdf(&self, options: PdfOptions) -> DriverResult<Vec<u8>> {
        self.inner.print_pdf(options).await
    }

    async fn network_quiet(
        &self,
        quiet: Duration,
        max: Duration,
        disarm: NetQuietDisarm,
    ) -> DriverResult<NetQuiet> {
        self.inner.network_quiet(quiet, max, disarm).await
    }

    fn with_eviction(&self, budget: EvictionBudget) -> Option<Arc<dyn TabDriver>> {
        let inner = self.inner.with_eviction(budget)?;
        Some(Arc::new(Self {
            inner,
            tab: self.tab.clone(),
        }))
    }

    fn capture(&self) -> &dyn CaptureDriver {
        self.inner.capture()
    }
}
