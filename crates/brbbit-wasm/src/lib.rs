//! The engine behind three exports, with no imports: any WebAssembly host
//! can load it, whatever JavaScript runtime it has around it.
//!
//! A host writes a JSON request into memory it got from [`brbbit_alloc`],
//! calls [`brbbit_dispatch`], reads the reply and frees both buffers with
//! [`brbbit_free`]. A reply is four bytes of little-endian length followed by
//! that many bytes of JSON.

/// Reserves `len` bytes for the host to write into.
#[no_mangle]
pub extern "C" fn brbbit_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// Releases a buffer of `len` bytes that [`brbbit_alloc`] or
/// [`brbbit_dispatch`] handed out.
///
/// # Safety
/// `pointer` and `len` must be exactly what one of those calls answered, and
/// each buffer is freed once.
#[no_mangle]
pub unsafe extern "C" fn brbbit_free(pointer: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(pointer, 0, len));
}

/// Answers the JSON request at `pointer`. The reply's buffer is `4 + n` bytes
/// long, `n` being the length its first four bytes spell.
///
/// # Safety
/// `pointer` must come from [`brbbit_alloc`] and hold `len` written bytes.
#[no_mangle]
pub unsafe extern "C" fn brbbit_dispatch(pointer: *const u8, len: usize) -> *mut u8 {
    let request = std::slice::from_raw_parts(pointer, len);
    let reply = match std::str::from_utf8(request) {
        Ok(request) => brbbit_core::handle(request),
        Err(_) => r#"{"ok":false,"error":"the request is not UTF-8"}"#.to_owned(),
    };

    let out = brbbit_alloc(4 + reply.len());
    let header = (reply.len() as u32).to_le_bytes();
    std::ptr::copy_nonoverlapping(header.as_ptr(), out, 4);
    std::ptr::copy_nonoverlapping(reply.as_ptr(), out.add(4), reply.len());
    out
}
