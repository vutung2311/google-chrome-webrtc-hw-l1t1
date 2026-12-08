(() => {
  if (window.__webrtcHwL1T1Installed) {
    return;
  }
  window.__webrtcHwL1T1Installed = true;

  const state = (window.__webrtcHwL1T1 = {
    enabled: true,
    debug: false,
    rewrites: 0,
    workerPatches: 0,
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

  function workerBootstrap(origOrigin, origUrl) {
    const resolveRootRelative = (u) =>
      typeof u === "string" && u.startsWith("/") && !u.startsWith("//")
        ? origOrigin + u
        : u;

    const origImportScripts = self.importScripts;
    self.importScripts = function importScripts(...urls) {
      return origImportScripts.apply(this, urls.map(resolveRootRelative));
    };

    if (typeof self.fetch === "function") {
      const origFetch = self.fetch;
      self.fetch = function fetch(input, init) {
        if (typeof input === "string") {
          input = resolveRootRelative(input);
        }
        return arguments.length >= 2
          ? origFetch.call(this, input, init)
          : origFetch.call(this, input);
      };
    }

    const OrigURL = self.URL;
    if (typeof OrigURL === "function") {
      function PatchedURL(url, base) {
        if (
          base !== undefined &&
          base !== null &&
          String(base).startsWith("blob:")
        ) {
          base = origUrl;
        }
        return arguments.length >= 2
          ? new OrigURL(url, base)
          : new OrigURL(url);
      }
      PatchedURL.prototype = OrigURL.prototype;
      Object.setPrototypeOf(PatchedURL, OrigURL);
      Object.defineProperty(PatchedURL, "name", { value: "URL" });
      self.URL = PatchedURL;
    }

    let currentOp = null;

    const extractEventOp = (eventName, ev) => {
      if (eventName === "rtctransform") {
        return ev && ev.transformer && ev.transformer.options
          ? ev.transformer.options.operation
          : null;
      }
      const data = ev && ev.data;
      if (
        data &&
        data.readable &&
        data.writable &&
        (data.operation === 0 || data.operation === "encrypt")
      ) {
        return data.operation;
      }
      return undefined;
    };

    const invokeWithEventOp = (eventName, handler, ctx, ev) => {
      const op = extractEventOp(eventName, ev);
      if (op === undefined) {
        return handler.call(ctx, ev);
      }
      const prev = currentOp;
      currentOp = op;
      try {
        return handler.call(ctx, ev);
      } finally {
        currentOp = prev;
      }
    };

    const origAddEventListener = self.addEventListener;
    self.addEventListener = function addEventListener(type, listener, options) {
      if (
        typeof listener === "function" &&
        (type === "rtctransform" || type === "message")
      ) {
        const wrappedListener = function wrappedListener(ev) {
          return invokeWithEventOp(type, listener, this, ev);
        };
        return origAddEventListener.call(this, type, wrappedListener, options);
      }
      return origAddEventListener.call(this, type, listener, options);
    };

    function installEventOpHook(propName, eventName) {
      let userHandler = null;
      let listenerInstalled = false;
      try {
        Object.defineProperty(self, propName, {
          configurable: true,
          enumerable: true,
          get() {
            return userHandler;
          },
          set(fn) {
            userHandler = typeof fn === "function" ? fn : null;
            if (!listenerInstalled) {
              listenerInstalled = true;
              origAddEventListener.call(self, eventName, (ev) => {
                if (userHandler) {
                  return invokeWithEventOp(eventName, userHandler, self, ev);
                }
              });
            }
          },
        });
      } catch (err) {
        console.warn("[WebRTC-HW-L1T1] failed to hook " + propName + ":", err);
      }
    }

    installEventOpHook("onrtctransform", "rtctransform");
    installEventOpHook("onmessage", "message");

    const OrigTransformStream = self.TransformStream;
    if (typeof OrigTransformStream === "function") {
      function WrappedTransformStream(
        transformer,
        writableStrategy,
        readableStrategy
      ) {
        let nextTransformer = transformer;
        if (
          (currentOp === 0 || currentOp === "encrypt") &&
          transformer &&
          typeof transformer.transform === "function"
        ) {
          const origTransform = transformer.transform;
          nextTransformer = Object.assign(
            Object.create(Object.getPrototypeOf(transformer)),
            transformer,
            {
              transform(chunk, controller) {
                let enqueued = false;
                const proxyController = {
                  get desiredSize() {
                    return controller.desiredSize;
                  },
                  enqueue(outChunk) {
                    enqueued = true;
                    return controller.enqueue(outChunk);
                  },
                  error(err) {
                    return controller.error(err);
                  },
                  terminate() {
                    return controller.terminate();
                  },
                };
                const releaseIfDropped = () => {
                  if (
                    !enqueued &&
                    typeof RTCEncodedVideoFrame !== "undefined" &&
                    chunk instanceof RTCEncodedVideoFrame
                  ) {
                    // Emit an empty ArrayBuffer so WebRTC transfers and destroys
                    // the underlying EncodedDataWrapper immediately (releasing the
                    // VA-API output bitstream buffer) while sending 0 RTP payload.
                    try {
                      chunk.data = new ArrayBuffer(0);
                      controller.enqueue(chunk);
                    } catch (err) {
                      console.warn(
                        "[WebRTC-HW-L1T1] empty frame release failed:",
                        err
                      );
                    }
                  }
                };
                let res;
                try {
                  res = origTransform.call(this, chunk, proxyController);
                } catch (err) {
                  releaseIfDropped();
                  throw err;
                }
                if (res && typeof res.then === "function") {
                  return res.then(
                    (val) => {
                      releaseIfDropped();
                      return val;
                    },
                    (err) => {
                      releaseIfDropped();
                      throw err;
                    }
                  );
                }
                releaseIfDropped();
                return res;
              },
            }
          );
        }
        return new OrigTransformStream(
          nextTransformer,
          writableStrategy,
          readableStrategy
        );
      }
      WrappedTransformStream.prototype = OrigTransformStream.prototype;
      Object.setPrototypeOf(WrappedTransformStream, OrigTransformStream);
      Object.defineProperty(WrappedTransformStream, "name", {
        value: "TransformStream",
      });
      self.TransformStream = WrappedTransformStream;
    }

    origImportScripts.call(self, origUrl);
  }

  if (
    /(^|\.)discord\.com$/i.test(location.hostname) &&
    typeof Worker === "function" &&
    typeof Blob === "function" &&
    typeof URL === "function"
  ) {
    const OrigWorker = window.Worker;

    function WrappedWorker(scriptURL, options) {
      if (
        !state.enabled ||
        !options ||
        options.name !== "encryption-worker" ||
        (options.type && options.type !== "classic")
      ) {
        return arguments.length >= 2
          ? new OrigWorker(scriptURL, options)
          : new OrigWorker(scriptURL);
      }

      let resolved;
      try {
        resolved = new URL(String(scriptURL), location.href);
      } catch (err) {
        console.warn(
          "[WebRTC-HW-L1T1] invalid worker URL, skipping wrapper:",
          err
        );
        return new OrigWorker(scriptURL, options);
      }

      if (
        (resolved.protocol !== "http:" && resolved.protocol !== "https:") ||
        resolved.origin !== location.origin
      ) {
        return new OrigWorker(scriptURL, options);
      }

      const bootstrapSrc =
        "(" +
        workerBootstrap.toString() +
        ")(" +
        JSON.stringify(resolved.origin) +
        "," +
        JSON.stringify(resolved.href) +
        ");";
      const blobUrl = URL.createObjectURL(
        new Blob([bootstrapSrc], { type: "application/javascript" })
      );

      let revoked = false;
      const revoke = () => {
        if (!revoked) {
          revoked = true;
          try {
            URL.revokeObjectURL(blobUrl);
          } catch (err) {
            console.warn(
              "[WebRTC-HW-L1T1] failed to revoke worker blob URL:",
              err
            );
          }
        }
      };

      let worker;
      try {
        worker = new OrigWorker(blobUrl, options);
      } catch (err) {
        revoke();
        console.warn(
          "[WebRTC-HW-L1T1] encryption-worker wrapper failed, falling back:",
          err
        );
        return new OrigWorker(scriptURL, options);
      }

      state.workerPatches += 1;
      if (state.workerPatches === 1 || state.debug) {
        console.info(
          "[WebRTC-HW-L1T1] wrapped Discord encryption-worker for VA-API bitstream release"
        );
      }

      const origTerminate = worker.terminate;
      worker.terminate = function terminate() {
        revoke();
        return origTerminate.call(this);
      };
      setTimeout(revoke, 60000);

      return worker;
    }

    WrappedWorker.prototype = OrigWorker.prototype;
    Object.setPrototypeOf(WrappedWorker, OrigWorker);
    Object.defineProperty(WrappedWorker, "name", { value: "Worker" });
    window.Worker = WrappedWorker;
  }
})();
