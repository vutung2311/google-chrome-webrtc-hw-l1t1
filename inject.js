(() => {
  if (window.__webrtcHwL1T1Installed) {
    return;
  }
  window.__webrtcHwL1T1Installed = true;

  const state = (window.__webrtcHwL1T1 = {
    enabled: true,
    debug: false,
    rewrites: 0,
  });

  if (
    typeof RTCPeerConnection === "undefined" ||
    typeof RTCRtpSender === "undefined"
  ) {
    return;
  }

  const NON_MEDIA_MIME = new Set([
    "video/rtx",
    "video/red",
    "video/ulpfec",
    "video/flexfec",
    "video/flexfec-03",
  ]);

  function isH264Encoding(enc, params) {
    const encMime = enc && enc.codec && enc.codec.mimeType;
    if (typeof encMime === "string") {
      return encMime.toLowerCase() === "video/h264";
    }
    if (params && Array.isArray(params.codecs)) {
      for (const codec of params.codecs) {
        if (!codec || typeof codec.mimeType !== "string") {
          continue;
        }
        const mime = codec.mimeType.toLowerCase();
        if (!mime.startsWith("video/") || NON_MEDIA_MIME.has(mime)) {
          continue;
        }
        return mime === "video/h264";
      }
    }
    return false;
  }

  function targetModeForEncoding(enc, params) {
    if (isH264Encoding(enc, params)) {
      if (enc && enc.scalabilityMode === undefined) {
        return undefined;
      }
      if (enc.scalabilityMode === "L1T1" || enc.scalabilityMode === "L1T2") {
        return enc.scalabilityMode;
      }
      return "L1T2";
    }
    return "L1T1";
  }

  function logRewrite(source, prevMode, nextMode) {
    if (state.debug || state.rewrites <= 10) {
      console.info(
        "[WebRTC-HW-L1T1]",
        source,
        prevMode ?? "(unset)",
        "->",
        nextMode
      );
    }
  }

  function rewriteEncodings(encodings, params, source) {
    let changed = false;
    const next = encodings.map((enc) => {
      if (!enc || typeof enc !== "object") {
        return enc;
      }
      const target = targetModeForEncoding(enc, params);
      if (target !== undefined && enc.scalabilityMode !== target) {
        changed = true;
        state.rewrites += 1;
        logRewrite(source, enc.scalabilityMode, target);
        return { ...enc, scalabilityMode: target };
      }
      return { ...enc };
    });
    return { changed, encodings: next };
  }

  function isVideoSenderCall(sender, params) {
    if (sender && sender.track && sender.track.kind === "video") {
      return true;
    }
    if (params && Array.isArray(params.codecs)) {
      for (const codec of params.codecs) {
        if (
          codec &&
          typeof codec.mimeType === "string" &&
          codec.mimeType.toLowerCase().startsWith("video/")
        ) {
          return true;
        }
      }
    }
    if (params && Array.isArray(params.encodings)) {
      for (const enc of params.encodings) {
        if (
          enc &&
          (enc.scalabilityMode !== undefined ||
            enc.scaleResolutionDownBy !== undefined ||
            enc.maxFramerate !== undefined)
        ) {
          return true;
        }
      }
    }
    return false;
  }

  const origAddTransceiver = RTCPeerConnection.prototype.addTransceiver;
  const origAddTrack = RTCPeerConnection.prototype.addTrack;
  const origSetParameters = RTCRtpSender.prototype.setParameters;
  const patchedBySetParams = new WeakSet();

  RTCPeerConnection.prototype.addTransceiver = function addTransceiver(
    trackOrKind,
    init
  ) {
    const origArgs = arguments;
    if (!state.enabled) {
      return origAddTransceiver.apply(this, origArgs);
    }

    const isVideo =
      trackOrKind === "video" ||
      (trackOrKind &&
        typeof trackOrKind === "object" &&
        trackOrKind.kind === "video");
    const direction = init && init.direction;
    const isSendCapable =
      !direction || direction === "sendrecv" || direction === "sendonly";

    if (!isVideo || !isSendCapable) {
      return origAddTransceiver.apply(this, origArgs);
    }

    let nextInit = null;
    if (
      init &&
      Array.isArray(init.sendEncodings) &&
      init.sendEncodings.length > 0
    ) {
      const res = rewriteEncodings(init.sendEncodings, null, "addTransceiver");
      if (res.changed) {
        nextInit = { ...init, sendEncodings: res.encodings };
      }
    } else if (trackOrKind && typeof trackOrKind === "object") {
      state.rewrites += 1;
      logRewrite("addTransceiver", "(unset)", "L1T1");
      nextInit = {
        ...(init || {}),
        sendEncodings: [{ scalabilityMode: "L1T1" }],
      };
    }

    if (!nextInit) {
      return origAddTransceiver.apply(this, origArgs);
    }

    try {
      return origAddTransceiver.call(this, trackOrKind, nextInit);
    } catch (err) {
      console.warn(
        "[WebRTC-HW-L1T1] addTransceiver override failed, retrying original:",
        err
      );
      return origAddTransceiver.apply(this, origArgs);
    }
  };

  RTCPeerConnection.prototype.addTrack = function addTrack(track) {
    const origArgs = arguments;
    const sender = origAddTrack.apply(this, origArgs);
    if (state.enabled && track && track.kind === "video" && sender) {
      queueMicrotask(() => {
        if (patchedBySetParams.has(sender) || !state.enabled) {
          return;
        }
        let params;
        try {
          params = sender.getParameters();
        } catch (err) {
          console.warn(
            "[WebRTC-HW-L1T1] addTrack getParameters failed:",
            err
          );
          return;
        }
        if (
          !params ||
          !Array.isArray(params.encodings) ||
          params.encodings.length === 0
        ) {
          return;
        }
        const res = rewriteEncodings(params.encodings, params, "addTrack");
        if (!res.changed) {
          return;
        }
        const nextParams = { ...params, encodings: res.encodings };
        origSetParameters.call(sender, nextParams).catch((err) => {
          console.warn(
            "[WebRTC-HW-L1T1] addTrack setParameters failed:",
            err
          );
        });
      });
    }
    return sender;
  };

  RTCRtpSender.prototype.setParameters = function setParameters(params) {
    const origArgs = arguments;
    if (
      !state.enabled ||
      !params ||
      !Array.isArray(params.encodings) ||
      params.encodings.length === 0 ||
      !isVideoSenderCall(this, params)
    ) {
      return origSetParameters.apply(this, origArgs);
    }

    patchedBySetParams.add(this);
    const res = rewriteEncodings(params.encodings, params, "setParameters");
    if (!res.changed) {
      return origSetParameters.apply(this, origArgs);
    }

    const nextParams = { ...params, encodings: res.encodings };
    return origSetParameters.call(this, nextParams).catch((firstErr) => {
      console.warn(
        "[WebRTC-HW-L1T1] setParameters rejected, retrying original:",
        firstErr
      );
      let fresh = null;
      try {
        fresh = this.getParameters();
      } catch (getErr) {
        console.warn(
          "[WebRTC-HW-L1T1] getParameters failed during fallback:",
          getErr
        );
        return origSetParameters.apply(this, origArgs);
      }
      if (fresh && fresh.transactionId) {
        return origSetParameters.call(this, {
          ...params,
          transactionId: fresh.transactionId,
        });
      }
      return origSetParameters.apply(this, origArgs);
    });
  };
})();
