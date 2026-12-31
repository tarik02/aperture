//! The system's clipboard: text, text with marks, and pictures as PNG.

use std::{
    borrow::Cow,
    fmt::Display,
    io::Cursor,
    sync::{Mutex, MutexGuard},
};

use arboard::ImageData;
use napi::{
    Env, Error, Result, Task,
    bindgen_prelude::{AsyncTask, Buffer},
};
use napi_derive::napi;

/// Each form that is there, or that is to be.
#[napi(object)]
pub struct ClipboardContent {
    pub text: Option<String>,
    pub html: Option<String>,
    pub png: Option<Buffer>,
}

/// Kept, as on Linux what is copied is there for as long as whoever copied it.
static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);

struct Open(MutexGuard<'static, Option<arboard::Clipboard>>);

impl Open {
    fn new() -> Result<Self> {
        let mut clipboard = CLIPBOARD.lock().expect("not poisoned");
        if clipboard.is_none() {
            *clipboard = Some(arboard::Clipboard::new().map_err(refused)?);
        }
        Ok(Self(clipboard))
    }

    fn clipboard(&mut self) -> &mut arboard::Clipboard {
        self.0.as_mut().expect("opened by `new`")
    }
}

fn refused(why: impl Display) -> Error {
    Error::from_reason(why.to_string())
}

/// What there is none of is told as an error too, and is nothing here.
fn there<Form>(read: std::result::Result<Form, arboard::Error>) -> Result<Option<Form>> {
    match read {
        Ok(form) => Ok(Some(form)),
        Err(arboard::Error::ContentNotAvailable) => Ok(None),
        Err(why) => Err(refused(why)),
    }
}

fn encoded(image: &ImageData) -> Result<Vec<u8>> {
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, image.width as u32, image.height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(refused)?;
    writer.write_image_data(&image.bytes).map_err(refused)?;
    writer.finish().map_err(refused)?;
    Ok(png)
}

fn decoded(png: &[u8]) -> Result<ImageData<'static>> {
    let mut decoder = png::Decoder::new(Cursor::new(png));
    decoder.set_transformations(
        png::Transformations::normalize_to_color8() | png::Transformations::ALPHA,
    );
    let mut reader = decoder.read_info().map_err(refused)?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| Error::from_reason("the picture is too large"))?;
    let mut bytes = vec![0; size];
    let frame = reader.next_frame(&mut bytes).map_err(refused)?;
    bytes.truncate(frame.buffer_size());
    if frame.color_type == png::ColorType::GrayscaleAlpha {
        bytes = bytes
            .chunks_exact(2)
            .flat_map(|pixel| [pixel[0], pixel[0], pixel[0], pixel[1]])
            .collect();
    }
    Ok(ImageData {
        width: frame.width as usize,
        height: frame.height as usize,
        bytes: Cow::Owned(bytes),
    })
}

pub struct Reading;

impl Task for Reading {
    type Output = ClipboardContent;
    type JsValue = ClipboardContent;

    fn compute(&mut self) -> Result<ClipboardContent> {
        let mut open = Open::new()?;
        let clipboard = open.clipboard();
        let image = there(clipboard.get_image())?;
        Ok(ClipboardContent {
            text: there(clipboard.get_text())?,
            html: there(clipboard.get().html())?,
            png: image.as_ref().map(encoded).transpose()?.map(Buffer::from),
        })
    }

    fn resolve(&mut self, _env: Env, content: ClipboardContent) -> Result<ClipboardContent> {
        Ok(content)
    }
}

#[napi(ts_return_type = "Promise<ClipboardContent>")]
pub fn read_clipboard() -> AsyncTask<Reading> {
    AsyncTask::new(Reading)
}

pub struct Writing(ClipboardContent);

impl Task for Writing {
    type Output = bool;
    type JsValue = bool;

    fn compute(&mut self) -> Result<bool> {
        let mut open = Open::new()?;
        let clipboard = open.clipboard();
        let ClipboardContent { text, html, png } = &self.0;
        match (png, html, text) {
            (Some(png), _, _) => clipboard.set_image(decoded(png)?),
            (None, Some(html), text) => clipboard.set().html(html, text.as_ref()),
            (None, None, Some(text)) => clipboard.set_text(text),
            (None, None, None) => return Ok(false),
        }
        .map_err(refused)?;
        Ok(true)
    }

    fn resolve(&mut self, _env: Env, written: bool) -> Result<bool> {
        Ok(written)
    }
}

/// Puts a picture on the clipboard, or else text and its marks: it takes no more at once.
/// False when there is none of them.
#[napi(ts_return_type = "Promise<boolean>")]
pub fn write_clipboard(content: ClipboardContent) -> AsyncTask<Writing> {
    AsyncTask::new(Writing(content))
}
