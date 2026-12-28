//! GPUI takes every frame on the GPU for one of BT.601, and what a session sends is mostly
//! of BT.709: drawn so, a red of 200, 30, 30 is 185, 12, 32. The system changes the one into
//! the other without the frame leaving the GPU.

use std::ptr::{null_mut, NonNull};

use objc2_core_foundation::{CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType};
use objc2_core_video::{
    kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_601_4, kCVPixelBufferHeightKey,
    kCVPixelBufferIOSurfacePropertiesKey, kCVPixelBufferMetalCompatibilityKey,
    kCVPixelBufferPixelFormatTypeKey, kCVPixelBufferWidthKey,
    kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, CVPixelBuffer, CVPixelBufferGetHeight,
    CVPixelBufferGetWidth, CVPixelBufferPool,
};
use objc2_video_toolbox::{
    kVTPixelTransferPropertyKey_DestinationYCbCrMatrix, VTPixelTransferSession,
    VTSessionSetProperty,
};

#[derive(Default)]
pub struct Matrix {
    session: Option<CFRetained<VTPixelTransferSession>>,
    pool: Option<Pool>,
}

struct Pool {
    size: (usize, usize),
    buffers: CFRetained<CVPixelBufferPool>,
}

impl Matrix {
    /// The frame as GPUI draws it right; as it came where it is so, or where the system
    /// does not change it.
    pub fn drawable(&mut self, frame: CFRetained<CVPixelBuffer>) -> CFRetained<CVPixelBuffer> {
        // Safety: the key is one of the system's, and nobody asks for the mode.
        let matrix = unsafe { frame.attachment(kCVImageBufferYCbCrMatrixKey, null_mut()) };
        let drawn: &CFType = unsafe { kCVImageBufferYCbCrMatrix_ITU_R_601_4 };
        if matrix.is_none_or(|matrix| *matrix == *drawn) {
            return frame;
        }
        self.changed(&frame).unwrap_or(frame)
    }

    fn changed(&mut self, frame: &CVPixelBuffer) -> Option<CFRetained<CVPixelBuffer>> {
        let size = (CVPixelBufferGetWidth(frame), CVPixelBufferGetHeight(frame));
        if self.session.is_none() {
            self.session = session();
        }
        if self.pool.as_ref().is_none_or(|pool| pool.size != size) {
            self.pool = pool(size);
        }
        let (session, pool) = (self.session.as_ref()?, self.pool.as_ref()?);
        let mut made = null_mut();
        // Safety: what is made is written where there is room for it, and is this one's then.
        let made = unsafe {
            CVPixelBufferPool::create_pixel_buffer(None, &pool.buffers, NonNull::from(&mut made));
            CFRetained::from_raw(NonNull::new(made)?)
        };
        // Safety: nobody else has the one that is written to.
        (unsafe { session.transfer_image(frame, &made) } == 0).then_some(made)
    }
}

fn session() -> Option<CFRetained<VTPixelTransferSession>> {
    let mut made = null_mut();
    // Safety: as above, and the property is of the type that the system has for it.
    unsafe {
        VTPixelTransferSession::create(None, NonNull::from(&mut made));
        let session = CFRetained::from_raw(NonNull::new(made)?);
        let set = VTSessionSetProperty(
            &session,
            kVTPixelTransferPropertyKey_DestinationYCbCrMatrix,
            Some(kCVImageBufferYCbCrMatrix_ITU_R_601_4),
        );
        (set == 0).then_some(session)
    }
}

fn pool(size: (usize, usize)) -> Option<Pool> {
    let number = |value: usize| CFNumber::new_i64(value as i64);
    let surface = CFDictionary::<CFString, CFType>::empty();
    // Safety: the keys are the system's.
    let attributes = unsafe {
        CFDictionary::<CFString, CFType>::from_slices(
            &[
                kCVPixelBufferWidthKey,
                kCVPixelBufferHeightKey,
                kCVPixelBufferPixelFormatTypeKey,
                kCVPixelBufferIOSurfacePropertiesKey,
                kCVPixelBufferMetalCompatibilityKey,
            ],
            &[
                &number(size.0),
                &number(size.1),
                &number(kCVPixelFormatType_420YpCbCr8BiPlanarFullRange as usize),
                &surface,
                CFBoolean::new(true),
            ],
        )
    };
    let mut made = null_mut();
    // Safety: the attributes are of the types that the system has for them.
    let buffers = unsafe {
        CVPixelBufferPool::create(
            None,
            None,
            Some(attributes.as_opaque()),
            NonNull::from(&mut made),
        );
        CFRetained::from_raw(NonNull::new(made)?)
    };
    Some(Pool { size, buffers })
}
