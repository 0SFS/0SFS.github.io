"use strict";
/** Extracted from Earth App/vite/appFilesWorker.js; host policy controls retention.
 * Pages are always network-first; no media cache or app/runtime is constructed.
 * Cross-origin isolation (docs/docs/proposals/webassembly.md, step 3): the build
 * says whether it may isolate (manifest.isolation), the page says whether it
 * wants to in the worker's own address, `?keep=1&isolate=1`, which survives the
 * worker being stopped; a page changes either by registering another address. */
function install(worker, manifest) {
  const policy = new URL(worker.location.href).searchParams;
  // An address without a policy is an older page's: it kept files and did not isolate. A build that keeps nothing never does.
  const keeping = manifest.keepFiles !== false && policy.get("keep") !== "0";
  const isolation = manifest.isolation ?? "off";
  const isolating = isolation !== "off" && policy.get("isolate") === "1";
  const suffix = isolation === "report-only" ? "-Report-Only" : "";
  // COEP require-corp, not credentialless, which Safari may lack; CORP so an isolated page elsewhere may load these files.
  const isolationHeaders = isolating ? [[`Cross-Origin-Opener-Policy${suffix}`, "same-origin"],
    [`Cross-Origin-Embedder-Policy${suffix}`, "require-corp"], ["Cross-Origin-Resource-Policy", "cross-origin"]] : [];
  // Bodiless statuses: a Response with one of these cannot be given a body, even an empty stream.
  const bodiless = new Set([101, 103, 204, 205, 304]);
  /** The response as served, with the isolation headers; stored responses keep what the server sent. Status 0 and opaque redirects cannot be rebuilt. */
  const served = response => {
    if (!isolationHeaders.length || !response || response.status === 0 || response.type === "opaqueredirect" || response.type === "opaque") return response;
    const headers = new Headers(response.headers);
    for (const [name, value] of isolationHeaders) headers.set(name, value);
    return new Response(bodiless.has(response.status) ? null : response.body, { status: response.status, statusText: response.statusText, headers });
  };
  // Documents and workers carry the page's isolation; other same-origin loads need no headers, so they pass by unless kept.
  const needsHeaders = request => request.mode === "navigate" || request.destination === "worker" || request.destination === "sharedworker";
  const files = manifest.files.map(file => file.url);
  const paths = new Set(files.map(name => new URL(name, worker.location.href).pathname));
  // One store for the worker's own address: a build's files, whichever of its pages asked for them.
  const cacheName = `${manifest.cacheNamespace} ${new URL(worker.location.href).pathname}`;
  const base = new URL(manifest.base, worker.location.origin);
  const retained = new Set(manifest.retainedFiles.map(file => new URL(file.url, worker.location.href).pathname));
  const matchOptions = { ignoreVary: true, ignoreSearch: true };
  // Set when the page turns keeping off: until the page closes, this worker still sees its requests, and passes them by.
  let forgotten = false;

  /** A response worth keeping: the file itself, from this site. */
  const keepable = response => Boolean(response) && response.ok && response.status === 200 && response.type === "basic" && !response.redirected;

  /** The path of a URL this build lists, or null. */
  const listed = href => {
    let url;
    try { url = new URL(href, worker.location.href); } catch { return null; }
    return url.origin === worker.location.origin && paths.has(url.pathname) ? url.pathname : null;
  };

  async function answer(event, request, path) {
    const cache = await worker.caches.open(cacheName);
    const kept = await cache.match(path, matchOptions);
    if (kept) return kept;
    const response = await worker.fetch(request);
    if (keepable(response)) event.waitUntil(cache.put(path, response.clone()).catch(() => {}));
    return response;
  }

  worker.addEventListener("install", event => {
    // The fetch handler below answers no other site's request. Where the browser can route without the worker
    // (static routing), the build's named hosts go straight to the network, so tile loads do not wake it. Never this
    // worker's own host. A browser that refuses the rules still installs the worker, which passes those requests by.
    const hosts = (manifest.networkHosts ?? []).filter(hostname => hostname !== worker.location.hostname);
    if (hosts.length && typeof event.addRoutes === "function" && typeof worker.URLPattern === "function") {
      event.waitUntil(Promise.resolve()
        .then(() => event.addRoutes(hosts.map(hostname => ({ condition: { urlPattern: new worker.URLPattern({ hostname }) }, source: "network" }))))
        .catch(() => {}));
    }
    // Nothing is fetched ahead: files are kept as the app asks for them. The new list takes over at once.
    event.waitUntil(worker.skipWaiting());
  });

  worker.addEventListener("activate", event => {
    event.waitUntil((async () => {
      // The page is asked for while the worker starts, not after.
      await worker.registration.navigationPreload?.enable().catch(() => {});
      // A worker that keeps nothing has no store: what an earlier one kept goes, as the page that turned keeping off asks.
      if (!keeping) await worker.caches.delete(cacheName).catch(() => {});
      else {
        const cache = await worker.caches.open(cacheName);
        // Older pages may still request their files. Deletion is an explicit host
        // policy; retained legacy resources survive either activation policy.
        if (manifest.retention === "current-only") for (const request of await cache.keys()) {
          if (!paths.has(new URL(request.url).pathname) && !retained.has(new URL(request.url).pathname)) await cache.delete(request);
        }
      }
      await worker.clients.claim();
    })());
  });

  worker.addEventListener("fetch", event => {
    const request = event.request;
    if (request.method !== "GET") return;
    if (request.mode === "navigate") {
      event.respondWith((async () => {
        // The request made while the worker started, if the browser made one; a failed one is asked again, as a page without this worker would be.
        const preloaded = await Promise.resolve(event.preloadResponse).catch(() => undefined);
        return served(preloaded || await worker.fetch(request));
      })());
      return;
    }
    // As coi-serviceworker: a request that may only be answered from the browser's cache is not this worker's to fetch.
    if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
    let url;
    try { url = new URL(request.url); } catch { return; }
    const own = url.origin === worker.location.origin;
    const isolate = () => { if (isolationHeaders.length && own && needsHeaders(request)) event.respondWith(worker.fetch(request).then(served)); };
    if (forgotten || !keeping) { isolate(); return; }
    const path = listed(request.url);
    if (path) { event.respondWith(answer(event, request, path).then(served)); return; }
    // Existing older files are usable by still-open pages. Do not acquire an
    // unknown file merely because the worker controls the deployment root.
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) { isolate(); return; }
    if (retained.has(url.pathname) || manifest.retention === "retain-older") event.respondWith((async () => {
      const cache = await worker.caches.open(cacheName);
      const old = await cache.match(url.pathname, matchOptions);
      if (old) return served(old);
      if (retained.has(url.pathname)) return served(await answer(event, request, url.pathname));
      return served(await worker.fetch(request));
    })());
    else isolate();
  });

  // The page names what it loaded before this worker controlled it; those files are kept from the browser's cache.
  worker.addEventListener("message", event => {
    const data = event.data;
    if (manifest.identity && data?.identity !== manifest.identity) return;
    if (data?.type === "foss-earth-forget") forgotten = true;
    if (!keeping || data?.type !== "foss-earth-keep" || !Array.isArray(data.urls)) return;
    forgotten = false;
    event.waitUntil((async () => {
      const cache = await worker.caches.open(cacheName);
      for (const href of data.urls) {
        const path = typeof href === "string" ? listed(href) : null;
        if (forgotten || !path || await cache.match(path, matchOptions)) continue;
        const response = await worker.fetch(path, { cache: "force-cache" }).catch(() => null);
        if (keepable(response)) await cache.put(path, response).catch(() => {});
      }
    })());
  });
}

install(self, {"schemaVersion":1,"base":"/","scope":"/","workerFile":"foss-earth-sw.js","cacheNamespace":"0sfs-app-files","identity":null,"retention":"retain-older","isolation":"enforce","keepFiles":false,"networkHosts":[],"files":[{"url":"/assets/abstractAudioBus-C7DOF6da.js"},{"url":"/assets/abstractSoundInstance-BqYjg609.js"},{"url":"/assets/abstractSoundSource-Cnu8WkdW.js"},{"url":"/assets/animation-DCqrrLVJ.js"},{"url":"/assets/animationGroup-BeHb7QRu.js"},{"url":"/assets/atlasImagery.worker-Cl9IDYst.js"},{"url":"/assets/attitudeRenderer-BFR9Loeq.js"},{"url":"/assets/audio-dsp-hg0dJa9T.wasm"},{"url":"/assets/audioEngine-DJiIeFQR.js"},{"url":"/assets/babylon-shader-store-D-XQlhUT.js"},{"url":"/assets/babylon-shaders-glsl-CovYPAox.js"},{"url":"/assets/babylon-shaders-static-B5ITpmlb.js"},{"url":"/assets/babylon-shaders-wgsl-CmAujgXY.js"},{"url":"/assets/baseTexture.polynomial-DySIuBCt.js"},{"url":"/assets/basisTextureLoader-D_N_-JdW.js"},{"url":"/assets/brdfTextureTools-DC8Hi1Jg.js"},{"url":"/assets/browser-LU-BzDFj.js"},{"url":"/assets/browser-SVqs8N5c.js"},{"url":"/assets/buffer-Fqm-Uhlp.js"},{"url":"/assets/cameraInputsManager-BbO1G6P6.js"},{"url":"/assets/cameraMath-C7akZyHP.js"},{"url":"/assets/catalogue-AtxqOR8n.js"},{"url":"/assets/centeredStick-Bzbcw-CR.js"},{"url":"/assets/client-BdP0ZJQe.js"},{"url":"/assets/compassCenterSphere-_-o2Rq0y.js"},{"url":"/assets/constants-CyZt4oGm.js"},{"url":"/assets/controlPosition-C7dahHmY.js"},{"url":"/assets/controlPosition-CzcCw_iL.css"},{"url":"/assets/createFlightSimApp-BWKxXBxw.css"},{"url":"/assets/createFlightSimApp-DN8FcYHh.js"},{"url":"/assets/createFullscreenNotice-DNk3NWep.js"},{"url":"/assets/createFullscreenNotice-k1miaR4J.css"},{"url":"/assets/createMultiplayerFeature-CH8xaVko.js"},{"url":"/assets/createMultiplayerFeature-DzCGQ0Cc.css"},{"url":"/assets/createPhoneControllerApp-DZW6ovbV.css"},{"url":"/assets/createPhoneControllerApp-p1bi4MKp.js"},{"url":"/assets/createPhoneControlSession-LQwf8sgn.js"},{"url":"/assets/createPhonePairingPanel-Cquj6mWe.js"},{"url":"/assets/createPhonePairingPanel-CUZwpwy7.css"},{"url":"/assets/createReplayApp-B_iUFqua.css"},{"url":"/assets/createReplayApp-uZLGuBCj.js"},{"url":"/assets/cubemapToSphericalPolynomial-C9visVUJ.js"},{"url":"/assets/dataBuffer-C-wqV4qF.js"},{"url":"/assets/dds-DJFkQiLP.js"},{"url":"/assets/ddsTextureLoader-DIZRW-J_.js"},{"url":"/assets/decorators-BOtej2xA.js"},{"url":"/assets/devTools-DmD3AOL3.js"},{"url":"/assets/discBuilder-DBosVnYV.js"},{"url":"/assets/drawWrapper-DxEc7k4_.js"},{"url":"/assets/drawWrapper.functions-t22iQNzU.js"},{"url":"/assets/droneFeature-D14bTG51.js"},{"url":"/assets/droneFeature-DYVxQlpF.css"},{"url":"/assets/dspProcessor-B313eoNk.js"},{"url":"/assets/dumpTools-DeFU2U4v.js"},{"url":"/assets/earthAreaGeometry-BB0Fn3hx.js"},{"url":"/assets/earthAreaOverlay-Cboa43PU.js"},{"url":"/assets/effectFallbacks-Bqk6JgKu.js"},{"url":"/assets/effectRenderer-Ccr6EH6J.js"},{"url":"/assets/egm2008-15-nvvz7MYe.bin"},{"url":"/assets/egm2008-30-BpPXoGjA.bin"},{"url":"/assets/egm2008-60-bDxgbz8U.bin"},{"url":"/assets/electric-sound-BABT8VBY.wasm"},{"url":"/assets/engine-smoke-flipbook-LU3ukRVc.png"},{"url":"/assets/engineStore-DYzBhiRl.js"},{"url":"/assets/envTextureLoader-DjTBPrSU.js"},{"url":"/assets/exrTextureLoader-Ct7W2DqL.js"},{"url":"/assets/f135-exhaust-lut.manifest-D7l9CMQO.json"},{"url":"/assets/f135-exhaust-spatial-Bz5-hsfX.png"},{"url":"/assets/flightState-BSw639wK.js"},{"url":"/assets/floatingOriginMatrixOverrides-D4gbxt6t.js"},{"url":"/assets/flowGraphArrayIndexBlock-CL0XWjUN.js"},{"url":"/assets/flowGraphAssetsContext-WtUyuDAI.js"},{"url":"/assets/flowGraphAsyncExecutionBlock-BiLpVBmb.js"},{"url":"/assets/flowGraphBezierCurveEasingBlock-BD4QbI53.js"},{"url":"/assets/flowGraphBinaryOperationBlock-e-EmYR3S.js"},{"url":"/assets/flowGraphBlock-BfCG8hXK.js"},{"url":"/assets/flowGraphBranchBlock-CqdDR0Ox.js"},{"url":"/assets/flowGraphCachedOperationBlock-BZG3roOp.js"},{"url":"/assets/flowGraphCancelDelayBlock-sC_F053r.js"},{"url":"/assets/flowGraphCodeExecutionBlock-C5mMwimc.js"},{"url":"/assets/flowGraphConditionalDataBlock-C8ufVsuW.js"},{"url":"/assets/flowGraphConsoleLogBlock-C2Uk6U9R.js"},{"url":"/assets/flowGraphConstantBlock-CnvnuqDY.js"},{"url":"/assets/flowGraphContextBlock-Ds3d3Skq.js"},{"url":"/assets/flowGraphCounterBlock-o3C7HwPS.js"},{"url":"/assets/flowGraphDataSwitchBlock-Ba7hv06K.js"},{"url":"/assets/flowGraphDebounceBlock-BoCuib5d.js"},{"url":"/assets/flowGraphDoNBlock-DyxCLDGd.js"},{"url":"/assets/flowGraphEasingBlock-BC39XuUB.js"},{"url":"/assets/flowGraphExecutionBlock-Crzm0aiI.js"},{"url":"/assets/flowGraphExecutionBlockWithOutSignal-BxPQEddy.js"},{"url":"/assets/flowGraphFlipFlopBlock-BAXjTvYe.js"},{"url":"/assets/flowGraphForLoopBlock-DG2CGdqu.js"},{"url":"/assets/flowGraphFunctionReferenceBlock-Bu371W7n.js"},{"url":"/assets/flowGraphGetAssetBlock-3QgyVJ8e.js"},{"url":"/assets/flowGraphGetPropertyBlock-CzPmHV5D.js"},{"url":"/assets/flowGraphGetVariableBlock-BwJ7XJ5F.js"},{"url":"/assets/flowGraphIndexOfBlock-DVHnlE-8.js"},{"url":"/assets/flowGraphInterpolationBlock-DQEccFlX.js"},{"url":"/assets/flowGraphJsonPointerParserBlock-CH-jIgR0.js"},{"url":"/assets/flowGraphMathBlocks-CZCQjfDL.js"},{"url":"/assets/flowGraphMathCombineExtractBlocks-BFeFWRzx.js"},{"url":"/assets/flowGraphMatrixMathBlocks--Gj-Z735.js"},{"url":"/assets/flowGraphMeshPickEventBlock-BJicbRW5.js"},{"url":"/assets/flowGraphMultiGateBlock-bl-mo5md.js"},{"url":"/assets/flowGraphPauseAnimationBlock-C9eX9lMY.js"},{"url":"/assets/flowGraphPlayAnimationBlock-ZDutlXwm.js"},{"url":"/assets/flowGraphPointerOutEventBlock-DSnEwrp0.js"},{"url":"/assets/flowGraphPointerOverEventBlock-871Iw5pi.js"},{"url":"/assets/flowGraphReceiveCustomEventBlock-DbQQyTze.js"},{"url":"/assets/flowGraphSceneReadyEventBlock-B96m4j7D.js"},{"url":"/assets/flowGraphSceneTickEventBlock-ZQXv4OoA.js"},{"url":"/assets/flowGraphSendCustomEventBlock-dAWUVpoX.js"},{"url":"/assets/flowGraphSequenceBlock-BtB3ZnFu.js"},{"url":"/assets/flowGraphSetDelayBlock-DWsuU2wf.js"},{"url":"/assets/flowGraphSetPropertyBlock-DiBikviW.js"},{"url":"/assets/flowGraphSetVariableBlock-9izmzGhX.js"},{"url":"/assets/flowGraphStopAnimationBlock-CIGVUeIb.js"},{"url":"/assets/flowGraphSwitchBlock-BTREKeW2.js"},{"url":"/assets/flowGraphThrottleBlock-CyEiJKjh.js"},{"url":"/assets/flowGraphTransformCoordinatesSystemBlock-BVN_YmMC.js"},{"url":"/assets/flowGraphTypeToTypeBlocks-D1qQ9tQE.js"},{"url":"/assets/flowGraphUnaryOperationBlock-BlKNjrT1.js"},{"url":"/assets/flowGraphVectorMathBlocks-kZb12ku3.js"},{"url":"/assets/flowGraphWaitAllBlock-C0tC47cj.js"},{"url":"/assets/flowGraphWhileLoopBlock-CrjkYQKa.js"},{"url":"/assets/google-CcKsaU5_.js"},{"url":"/assets/google-xHymeLgs.wasm"},{"url":"/assets/googlePreparation.worker-BFX40oM6.js"},{"url":"/assets/ground-CF29-xhB.wasm"},{"url":"/assets/groundBvh.worker-fJ4Mzvcq.js"},{"url":"/assets/guid-BXdVC_j_.js"},{"url":"/assets/hdrTextureLoader-aw7jKcU5.js"},{"url":"/assets/iesTextureLoader-ELzMbfkv.js"},{"url":"/assets/imageProcessing-DJ3kTy-j.js"},{"url":"/assets/index-bxbwoWco.css"},{"url":"/assets/index-Dr6jpA-Q.js"},{"url":"/assets/index.babylonjs-DQpGerxq.js"},{"url":"/assets/index.core-plugins-6SPqBI3G.js"},{"url":"/assets/instancedMesh-CS3eks7A.js"},{"url":"/assets/jpeg-js-DU_N4NI8.js"},{"url":"/assets/jsbsim_wasm-C7GUNUg3.wasm"},{"url":"/assets/jsbsim_wasm-DLJo4X8N.mjs"},{"url":"/assets/jsQR-DhH5ppsp.js"},{"url":"/assets/ktxTextureLoader-nDb-uyHj.js"},{"url":"/assets/light-B3sLucDr.js"},{"url":"/assets/lightConstants-BpHU2fVr.js"},{"url":"/assets/LoaderBase-ATuDWTDB-Dma9wrKU.js"},{"url":"/assets/logger-CuBYPcDK.js"},{"url":"/assets/material.detailMapConfiguration-DrWAXcW7.js"},{"url":"/assets/materialPluginBase-ECM9WEQW.js"},{"url":"/assets/math.axis-BKDwMMGi.js"},{"url":"/assets/math.color-B_LYgpDI.js"},{"url":"/assets/math.path-B1uV_wUg.js"},{"url":"/assets/math.plane-Bcw0Mmsf.js"},{"url":"/assets/math.scalar.functions-lnL7TJ7T.js"},{"url":"/assets/math.size-CITA4RnG.js"},{"url":"/assets/math.vector-cmnMnUM-.js"},{"url":"/assets/mesh-BUDtdQ53.js"},{"url":"/assets/mesh.vertexData.functions-CD4JOR2q.js"},{"url":"/assets/multirotor-Bv42DhvO.wasm"},{"url":"/assets/node-B7GW8kl9.js"},{"url":"/assets/observable-BmPG9gPP.js"},{"url":"/assets/openpbrMaterial-B5ljI98G.js"},{"url":"/assets/pairing-DWiIb-2o.js"},{"url":"/assets/panini-CmE4KtXq.js"},{"url":"/assets/parameterCatalogue-DiuE4Utn.js"},{"url":"/assets/peerTransport-BWmhHrwI.js"},{"url":"/assets/perfCounter-BPyl0ncZ.js"},{"url":"/assets/phoneAttitude-g9D2w3Q4.js"},{"url":"/assets/PhoneQuadcopter-D2lsS6mP.css"},{"url":"/assets/PhoneQuadcopter-DIEef9AU.js"},{"url":"/assets/pointerEvents-Cgm5D4Vl.js"},{"url":"/assets/precisionDate-CfCevjl-.js"},{"url":"/assets/preload-helper-BLdHbfdN.js"},{"url":"/assets/quadEngineMonitor-CmTP9trg.css"},{"url":"/assets/quadEngineMonitor-Cw543pub.js"},{"url":"/assets/raster-DlwdWSMe.wasm"},{"url":"/assets/renderTargetTexture-sVDizxWA.js"},{"url":"/assets/replayHost-8M0ZwNWH.js"},{"url":"/assets/rgbdTextureTools-JdqfVbCy.js"},{"url":"/assets/rolldown-runtime-hePW80VL.js"},{"url":"/assets/scene-yR6_VnWS.js"},{"url":"/assets/settings-CgCTBzWv.js"},{"url":"/assets/shaderLanguage-CsgORKnQ.js"},{"url":"/assets/shaderMaterial-CAgU6Fh_.js"},{"url":"/assets/shell-CBaHZ8lH.js"},{"url":"/assets/sky-CRaPsUzR.wasm"},{"url":"/assets/sky-shared-D-4V-MY1.wasm"},{"url":"/assets/skyEvaluation.worker-DaoednKI.js"},{"url":"/assets/skySharedHelper.worker-BqIP9ECd.js"},{"url":"/assets/spatialWebAudio-Dqo5z6Mu.js"},{"url":"/assets/spatialWebAudioUpdaterComponent-DG5vJVRQ.js"},{"url":"/assets/standardMaterial-BALa04sd.js"},{"url":"/assets/terrain-BV6hpVhg.wasm"},{"url":"/assets/terrainDecode.worker-CbTest9A.js"},{"url":"/assets/terrainHeights.worker-B0sNYm75.js"},{"url":"/assets/terrainMesh.worker-DEgq3omT.js"},{"url":"/assets/terrainRegionOverlay-Cmv8-QIt.js"},{"url":"/assets/texture-DEg7YZ8K.js"},{"url":"/assets/textureTools-C1CSav3h.js"},{"url":"/assets/tgaTextureLoader-CqhhocF6.js"},{"url":"/assets/thinEngine-BEX39FLr.js"},{"url":"/assets/tier0-BkT7rtHM.js"},{"url":"/assets/tier1-CTS8wASU.js"},{"url":"/assets/tier2-VXB6WqZn.js"},{"url":"/assets/tools-fPRER5-H.js"},{"url":"/assets/tools.functions-DFcfoCMe.js"},{"url":"/assets/typeStore-Cu_sj2zM.js"},{"url":"/assets/ui-BfwX5JZk.js"},{"url":"/assets/useFullscreenOffer-BnwtgTKi.js"},{"url":"/assets/vectorDecode.worker-DN1JE8Qb.js"},{"url":"/assets/viewer-acFU4YcX.js"},{"url":"/assets/voice-DaR2s9SC.wasm"},{"url":"/assets/voice-oDR292aE.wasm"},{"url":"/assets/webAudioBaseSubGraph-DHgSoCh-.js"},{"url":"/assets/webAudioBus-gFsnGNE3.js"},{"url":"/assets/webAudioMainBus-BIDnQ44p.js"},{"url":"/assets/webAudioParameterComponent-B-p7nT7n.js"},{"url":"/assets/webRequest-dqz0dHXK.js"},{"url":"/assets/worldDetail-3qh3fcOu.js"},{"url":"/assets/worldDetail-CgGAXbPW.css"}],"retainedFiles":[]});
