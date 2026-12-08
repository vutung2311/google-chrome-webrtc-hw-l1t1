# google-chrome-webrtc-hw-l1t1

Arch Linux companion package for `google-chrome` that installs a signed local CRX3 external extension unlocking Linux VA-API WebRTC GPU encoding on Google Meet and Discord:

- Forces single-layer `L1T1` scalability on `VP9`/`AV1` WebRTC streams while preserving native GPU `H.264 L1T2`.
- **v1.1.0:** Wraps Discord's DAVE E2EE `encryption-worker` (`RTCRtpScriptTransform`) so dropped outgoing `RTCEncodedVideoFrame`s immediately release their `VaapiVideoEncodeAccelerator` output bitstream buffers instead of stalling capture and encoding (`Error: 2011`).

## Why

Upstream Chromium compiles VA-API temporal/spatial scalability modes (`L1T2`/`L1T3`/`L3T3_KEY`) out of desktop Linux behind `#if BUILDFLAG(IS_CHROMEOS)` in `media/gpu/vaapi/vaapi_wrapper.cc`, causing Linux Google Chrome to fall back to CPU `libvpx`/`libaom` whenever Meet or Discord requests temporal layers. Official Chrome on Linux still supports `L1T1` GPU encoding (`VP9`, `AV1` with `WebRtcAV1HWEncode`, and `H.264 L1T1`/`L1T2`) as well as local system `external_crx` packages under `/usr/share/google-chrome/extensions/`.

## Build & Install

```bash
makepkg -si
```

The signing key is persisted at `~/.local/share/google-chrome-webrtc-hw-l1t1/signing.pem` (`0600`) so the Chrome extension ID remains stable across rebuilds.

## Usage & Verification

1. Restart Google Chrome once after updating `~/.config/chrome-flags.conf` (ensure `WebRtcAV1HWEncode` and `AcceleratedVideoEncoder` are enabled).
2. Click **Enable extension** when prompted in each Chrome profile used for Meet or Discord (or enable it in `chrome://extensions`).
3. During a Meet or Discord call, inspect `chrome://webrtc-internals` and verify `encoderImplementation: VaapiVideoEncodeAccelerator` on outgoing video streams `>= 360p` (`>= 270p` for AV1).
4. In DevTools console on Meet/Discord, inspect `window.__webrtcHwL1T1` (`{ enabled, debug, rewrites }`). Set `window.__webrtcHwL1T1.debug = true` to log every rewrite.

## Uninstall

```bash
sudo pacman -R google-chrome-webrtc-hw-l1t1
```
