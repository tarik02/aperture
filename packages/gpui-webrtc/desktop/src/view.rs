//! The view of a video track.

use std::sync::Arc;

use gpui::{
    div, img, prelude::*, AnyElement, App, AppContext as _, Context, Entity, ObjectFit,
    RenderImage, Task, Window,
};

use crate::{
    frames::{self, Feed, Frame},
    GpuiVideoViewChanged, GpuiVideoViewContext, GpuiVideoViewProps, GpuiVideoViewSpec,
};

pub struct VideoView {
    picture: Option<Entity<Picture>>,
}

impl GpuiVideoViewSpec for VideoView {
    fn create(_props: &GpuiVideoViewProps, _cx: &mut GpuiVideoViewContext) -> Self {
        Self { picture: None }
    }

    fn update(
        &mut self,
        _props: &GpuiVideoViewProps,
        _changed: GpuiVideoViewChanged,
        _cx: &mut GpuiVideoViewContext,
    ) {
    }

    fn render(
        &mut self,
        props: &GpuiVideoViewProps,
        _window: &mut Window,
        cx: &mut GpuiVideoViewContext,
    ) -> AnyElement {
        let Some(app) = cx.app() else {
            return div().into_any_element();
        };
        let picture = self
            .picture
            .get_or_insert_with(|| app.new(Picture::new))
            .clone();
        let track = props.track().to_string();
        let covers = props.covers();
        picture.update(app, |picture, cx| picture.set(track, covers, cx));
        div().size_full().child(picture).into_any_element()
    }
}

/// Draws the latest frame, again whenever there is another, without React.
struct Picture {
    track: String,
    covers: bool,
    feed: Option<Arc<Feed>>,
    watching: Option<Task<()>>,
    /// The images drawn last, the latest at the end. The one before the latest may still be
    /// in a frame of the window that is on its way, and those before it are let go.
    drawn: Vec<Arc<RenderImage>>,
}

impl Picture {
    fn new(cx: &mut Context<Self>) -> Self {
        cx.on_release(|picture, cx: &mut App| {
            for image in picture.drawn.drain(..) {
                cx.drop_image(image, None);
            }
        })
        .detach();
        Self {
            track: String::new(),
            covers: false,
            feed: None,
            watching: None,
            drawn: Vec::new(),
        }
    }

    fn set(&mut self, track: String, covers: bool, cx: &mut Context<Self>) {
        if self.covers != covers {
            self.covers = covers;
            cx.notify();
        }
        if self.track == track {
            return;
        }
        self.feed = (!track.is_empty()).then(|| frames::feed(&track));
        self.track = track;
        self.watching = self.feed.as_ref().map(|feed| {
            let news = feed.watch();
            cx.spawn(async move |picture, cx| {
                while news.recv().await.is_ok() {
                    if picture.update(cx, |_, cx| cx.notify()).is_err() {
                        break;
                    }
                }
            })
        });
        cx.notify();
    }
}

impl Render for Picture {
    fn render(&mut self, window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        let fit = if self.covers {
            ObjectFit::Cover
        } else {
            ObjectFit::Contain
        };
        let picture = match self.feed.as_ref().and_then(|feed| feed.latest()) {
            None => None,
            #[cfg(target_os = "macos")]
            Some(Frame::Decoded(frame)) => pixels(&frame).map(|pixels| {
                gpui::surface(pixels)
                    .object_fit(fit)
                    .size_full()
                    .into_any_element()
            }),
            Some(Frame::Image(image)) => {
                if !self
                    .drawn
                    .last()
                    .is_some_and(|last| Arc::ptr_eq(last, &image))
                {
                    self.drawn.push(image.clone());
                }
                while self.drawn.len() > 2 {
                    let _ = window.drop_image(self.drawn.remove(0));
                }
                Some(img(image).object_fit(fit).size_full().into_any_element())
            }
        };
        div().size_full().overflow_hidden().children(picture)
    }
}

/// The frame where the system's decoder left it, when that is in the one layout GPUI draws.
#[cfg(target_os = "macos")]
pub fn pixels(
    frame: &libwebrtc::video_frame::BoxVideoFrame,
) -> Option<objc2_core_foundation::CFRetained<objc2_core_video::CVPixelBuffer>> {
    use std::ptr::NonNull;

    use objc2_core_foundation::CFRetained;
    use objc2_core_video::{
        kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, CVPixelBuffer,
        CVPixelBufferGetPixelFormatType,
    };

    let buffer = frame.buffer.as_native()?.get_cv_pixel_buffer();
    let buffer = NonNull::new(buffer.cast::<CVPixelBuffer>())?;
    // Safety: the frame holds the buffer, which is retained here before the frame is let go.
    let buffer = unsafe { CFRetained::retain(buffer) };
    let format = CVPixelBufferGetPixelFormatType(&buffer);
    (format == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange).then_some(buffer)
}
