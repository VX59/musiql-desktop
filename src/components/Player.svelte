<script>
    import { onMount } from 'svelte';
    import {
        currentTrack,
        registerAudioElement,
        playNextFromQueue,
        playPrevious,
    } from '../stores/player.js';
    import { addToLibrary, removeFromLibrary, reportRecording, getSkips } from '../api/musiql.js';

    // (track) => void: show tracks that sound like this one.
    export let onLike = () => {};
    export let onArtistClick = () => {};
    export let onAlbumClick = () => {};

    let audioEl;
    let canvasEl;
    let paused = true;
    let currentTime = 0;
    let duration = 0;
    let volume = 1;
    let menuOpen = false;
    let skips = [];
    let showSkips = true;
    let playbackRate = 1;
    let _lastResetUri = null;
    let waveformPeaks = [];
    let _waveformUri = null;

    $: {
        const uri = $currentTrack?.uri ?? null;
        if (uri && uri !== _lastResetUri) {
            _lastResetUri = uri;
            playbackRate = 1;
            if (audioEl) audioEl.playbackRate = 1;
        }
    }

    $: progress = duration > 0 ? (currentTime / duration) * 100 : 0;
    $: volumeFill = volume * 100;
    $: speedFill = ((playbackRate - 0.75) / 0.75) * 100;
    $: if ($currentTrack?.uri) {
        getSkips($currentTrack.uri).then(r => { skips = r.skips; }).catch(() => { skips = []; });
    } else {
        skips = [];
    }

    function formatTime(s) {
        if (!s || isNaN(s)) return '0:00';
        const m = Math.floor(s / 60);
        const sec = Math.floor(s % 60);
        return `${m}:${sec.toString().padStart(2, '0')}`;
    }

    function seek(e) {
        const val = parseFloat(e.target.value);
        audioEl.currentTime = val;
        currentTime = val;
    }

    function setVolume(e) {
        volume = parseFloat(e.target.value);
        audioEl.volume = volume;
    }

    function setSpeed(e) {
        playbackRate = parseFloat(e.target.value);
        audioEl.playbackRate = playbackRate;
    }

    function resetSpeed() {
        playbackRate = 1;
        audioEl.playbackRate = 1;
    }

    async function computeWaveform(src) {
        waveformPeaks = [];
        try {
            const res = await fetch(src);
            const buf = await res.arrayBuffer();
            const audioCtx = new AudioContext();
            const decoded = await audioCtx.decodeAudioData(buf);
            const channel = decoded.getChannelData(0);
            const buckets = 600;
            const step = Math.floor(channel.length / buckets);
            const peaks = new Array(buckets);
            for (let i = 0; i < buckets; i++) {
                let max = 0;
                for (let j = 0; j < step; j++) {
                    const v = Math.abs(channel[i * step + j] || 0);
                    if (v > max) max = v;
                }
                peaks[i] = max;
            }
            waveformPeaks = peaks;
            audioCtx.close();
        } catch (_) {
            waveformPeaks = [];
        }
        drawWaveform();
    }

    function drawWaveform() {
        if (!canvasEl) return;
        const W = canvasEl.width;
        const H = canvasEl.height;
        const ctx = canvasEl.getContext('2d');
        ctx.clearRect(0, 0, W, H);
        if (!waveformPeaks.length) return;
        const playedX = duration > 0 ? (currentTime / duration) * W : 0;
        const barW = W / waveformPeaks.length;
        for (let i = 0; i < waveformPeaks.length; i++) {
            const x = i * barW;
            const barH = Math.max(1, waveformPeaks[i] * H * 0.88);
            const y = (H - barH) / 2;
            ctx.fillStyle = x < playedX ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.12)';
            ctx.fillRect(x, y, Math.max(1, barW - 0.5), barH);
        }
    }

function togglePlay() {
        if (audioEl.paused) audioEl.play();
        else audioEl.pause();
    }

    async function handleLibraryToggle() {
        if (!$currentTrack) return;
        if ($currentTrack.in_library) {
            await removeFromLibrary($currentTrack.uri);
            currentTrack.update(t => ({ ...t, in_library: false }));
        } else {
            await addToLibrary($currentTrack.uri);
            currentTrack.update(t => ({ ...t, in_library: true }));
        }
    }

    async function handleReportRerecord() {
        menuOpen = false;
        if (!$currentTrack) return;
        await reportRecording($currentTrack.uri);
    }

    onMount(() => {
        registerAudioElement(audioEl);

        // Keep the element: `audioEl` is nulled when this component is
        // destroyed, and every listener is removed then too, so a late
        // timeupdate can't read a null element.
        const el = audioEl;
        const onTimeUpdate = () => {
            currentTime = el.currentTime;
            drawWaveform();
        };
        const onLoadedMetadata = () => {
            duration = el.duration;
            const src = el.src;
            if (src && src !== _waveformUri) {
                _waveformUri = src;
                computeWaveform(src);
            }
        };
        const onPlay = () => { paused = false; };
        const onPause = () => { paused = true; };
        const listeners = [
            ['ended', playNextFromQueue],
            ['timeupdate', onTimeUpdate],
            ['loadedmetadata', onLoadedMetadata],
            ['play', onPlay],
            ['pause', onPause],
        ];
        for (const [event, fn] of listeners) el.addEventListener(event, fn);

        window.sample = playNextFromQueue;

        const ro = new ResizeObserver(() => {
            if (!canvasEl) return;
            const rect = canvasEl.getBoundingClientRect();
            canvasEl.width = Math.round(rect.width);
            canvasEl.height = Math.round(rect.height);
            drawWaveform();
        });
        setTimeout(() => { if (canvasEl) ro.observe(canvasEl); }, 0);

        return () => {
            for (const [event, fn] of listeners) el.removeEventListener(event, fn);
            ro.disconnect();
        };
    });
</script>

<svelte:window on:click={() => (menuOpen = false)} />

<div class="player-bar">
    <div class="now-playing">
        {#if $currentTrack?.thumbnail_url}
            <img class="album-thumb" src={$currentTrack.thumbnail_url} alt="album art" />
        {:else}
            <div class="album-thumb thumb-placeholder"></div>
        {/if}
        <div class="track-info">
            <button class="title-link" on:click={() => $currentTrack?.album_uri && onAlbumClick($currentTrack.album_uri)}>{$currentTrack?.title ?? ''}</button>
            <div class="artist">
                {#each ($currentTrack?.artists ?? []) as artist, i}
                    <button class="artist-link" on:click={() => onArtistClick(artist.uri)}>{artist.name}</button>{#if i < ($currentTrack?.artists ?? []).length - 1}, {/if}
                {/each}
            </div>
        </div>
        {#if $currentTrack}
            <div class="more-wrapper">
                <button class="more-btn" on:click|stopPropagation={() => (menuOpen = !menuOpen)}>⋮</button>
                {#if menuOpen}
                    <div class="dropdown">
                        <button on:click|stopPropagation={handleReportRerecord}>
                            Report for re-recording
                        </button>
                        <button on:click|stopPropagation={() => { showSkips = !showSkips; menuOpen = false; }}>
                            {showSkips ? 'Hide' : 'Show'} skip markers
                        </button>
                    </div>
                {/if}
            </div>
        {/if}
    </div>

    <div class="controls">
        <button class="ctrl-btn" on:click={togglePlay}>
            {paused ? 'play' : 'pause'}
        </button>
        <div class="progress-wrap">
            <div class="progress-container">
                <input
                    class="slider"
                    style="--fill: {progress}%"
                    type="range"
                    min="0"
                    max={duration || 100}
                    step="0.1"
                    value={currentTime}
                    on:input={seek}
                />
                <canvas bind:this={canvasEl} class="waveform-canvas"></canvas>
                {#if showSkips}
                    {#each skips as s}
                        <div class="skip-marker" style="left: calc(2px + {s} * (100% - 4px))"></div>
                    {/each}
                {/if}
                <span class="track-glow">
                    <span class="glow-value">{formatTime(currentTime)} / {formatTime(duration)}</span>
                </span>
            </div>
        </div>
    </div>

    <div class="nav-btns">
        <button class="ctrl-btn" on:click={playPrevious}>prev</button>
        <button class="ctrl-btn" on:click={playNextFromQueue}>next</button>
        <div class="vol-wrap">
            <div class="slider-track-wrap">
                <input
                    class="slider volume-slider"
                    style="--fill: {volumeFill}%"
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={volume}
                    on:input={setVolume}
                />
                <span class="track-glow">
                    <span class="glow-label">vol</span>
                    <span class="glow-value">{Math.round(volume * 100)}</span>
                </span>
            </div>
        </div>
        <div class="speed-wrap">
            <div class="slider-track-wrap">
                <input
                    class="slider speed-slider"
                    style="--fill: {speedFill}%"
                    type="range"
                    min="0.75"
                    max="1.5"
                    step="0.05"
                    value={playbackRate}
                    on:input={setSpeed}
                />
                <span class="track-glow">
                    <span class="glow-label">spd</span>
                    <span class="glow-value glow-reset" on:click={resetSpeed}>{playbackRate.toFixed(2)}</span>
                </span>
            </div>
        </div>
        {#if $currentTrack}
            <button class="ctrl-btn" on:click={() => onLike($currentTrack)}>like</button>
            <button class="ctrl-btn library-btn" on:click={handleLibraryToggle}>
                {$currentTrack.in_library ? '-' : '+'}
            </button>
        {/if}
    </div>
</div>

<audio bind:this={audioEl}></audio>

<style>
    .player-bar {
        position: fixed;
        bottom: 0;
        left: 0;
        width: 100%;
        display: grid;
        grid-template-columns: minmax(160px, 320px) 1fr auto;
        align-items: stretch;
        gap: 16px;
        padding: 0 8px;
        background: #efefed;
        box-shadow: 0 -2px 10px rgba(0, 0, 0, 0.12);
        z-index: 1000;
        box-sizing: border-box;
    }

    .now-playing {
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 12px 0;
    }
    .album-thumb {
        width: 44px;
        height: 44px;
        border-radius: 2px;
        object-fit: cover;
        flex-shrink: 0;
    }
    .thumb-placeholder {
        background: #ddd;
    }
    .track-info {
        min-width: 0;
        flex: 1;
    }
    .title-link {
        background: none;
        border: none;
        padding: 0;
        font-size: 14px;
        font-weight: 600;
        color: #111;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
        text-align: left;
        width: 100%;
        display: block;
    }
    .title-link:hover { text-decoration: underline; }
    .artist {
        font-size: 12px;
        color: #666;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .artist-link {
        background: none;
        border: none;
        padding: 0;
        font-size: 12px;
        color: #666;
        cursor: pointer;
    }
    .artist-link:hover { text-decoration: underline; color: #333; }

    .more-wrapper {
        position: relative;
        flex-shrink: 0;
    }
    .more-btn {
        width: 28px;
        height: 28px;
        padding: 0;
        border: none;
        border-radius: 2px;
        cursor: pointer;
        background: transparent;
        color: #555;
        font-size: 16px;
        line-height: 1;
    }
    .more-btn:hover { background: #e8e8e6; }
    .dropdown {
        position: absolute;
        left: 0;
        bottom: calc(100% + 6px);
        background: #fff;
        border-radius: 4px;
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
        z-index: 1100;
        min-width: 180px;
        overflow: hidden;
    }
    .dropdown button {
        display: block;
        width: 100%;
        padding: 10px 14px;
        border: none;
        background: none;
        text-align: left;
        font-size: 13px;
        color: #333;
        cursor: pointer;
        white-space: nowrap;
    }
    .dropdown button:hover { background: #f5f5f5; }

    .controls {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
    }

    .progress-wrap {
        flex: 1;
        display: flex;
        align-items: stretch;
        align-self: stretch;
        gap: 8px;
        min-width: 0;
    }

    /* shared slider styles */
    .slider {
        -webkit-appearance: none;
        appearance: none;
        height: 30px;
        margin: 0;
        padding: 0;
        background: transparent;
        outline: none;
        cursor: pointer;
    }
    .slider::-webkit-slider-runnable-track {
        height: 20px;
        border-radius: 6px;
        background:
            linear-gradient(to right, rgba(0,0,0,0.28) var(--fill), transparent var(--fill)),
            linear-gradient(to bottom, #888 0%, #ccc 28%, #f0f0f0 50%, #ccc 72%, #888 100%);
        box-shadow: inset 0 1px 2px rgba(0,0,0,0.35), 0 1px 0 rgba(255,255,255,0.6);
    }
    .slider::-webkit-slider-thumb {
        -webkit-appearance: none;
        appearance: none;
        width: 4px;
        height: 26px;
        border-radius: 3px;
        background: linear-gradient(to right, #606060, #d8d8d8 40%, #ffffff 50%, #d8d8d8 60%, #606060);
        box-shadow: 0 0 2px rgba(0,0,0,0.4);
        cursor: pointer;
        margin-top: -3px;
    }
    .slider::-moz-range-track {
        height: 20px;
        border-radius: 6px;
        background:
            linear-gradient(to right, rgba(0,0,0,0.28) var(--fill), transparent var(--fill)),
            linear-gradient(to bottom, #888 0%, #ccc 28%, #f0f0f0 50%, #ccc 72%, #888 100%);
        box-shadow: inset 0 1px 2px rgba(0,0,0,0.35), 0 1px 0 rgba(255,255,255,0.6);
    }
    .slider::-moz-range-thumb {
        width: 4px;
        height: 26px;
        border-radius: 3px;
        background: linear-gradient(to right, #606060, #d8d8d8 40%, #ffffff 50%, #d8d8d8 60%, #606060);
        box-shadow: 0 0 2px rgba(0,0,0,0.4);
        cursor: pointer;
        border: none;
    }

    /* progress bar stretches, volume is fixed width */
    .progress-container {
        position: relative;
        flex: 1;
        height: 100%;
        display: flex;
        align-items: center;
        overflow: hidden;
    }
    .progress-container .track-glow {
        top: auto;
        bottom: 6px;
        left: auto;
        right: 8px;
        transform: none;
        width: auto;
    }
    .progress-container .slider { flex: 1; width: 100%; height: 100%; }

    /* LCD screen style — progress bar only */
    .progress-container .slider::-webkit-slider-runnable-track {
        height: 100%;
        border-radius: 2px;
        background:
            repeating-linear-gradient(
                to right,
                rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px,
                transparent 1px, transparent 6px
            ),
            linear-gradient(to right, rgba(120, 120, 120, 0.5) var(--fill), #1c1c1c var(--fill));
        box-shadow:
            inset 0 0 0 1px rgba(0,0,0,0.6),
            inset 0 1px 3px rgba(0,0,0,0.4);
    }
    .progress-container .slider::-webkit-slider-thumb {
        width: 3px;
        height: 100%;
        border-radius: 1px;
        margin-top: 0;
        background: rgba(255, 255, 220, 0.95);
        box-shadow: 0 0 5px rgba(255,255,200,0.7);
    }
    .progress-container .slider::-moz-range-track {
        height: 100%;
        border-radius: 2px;
        background:
            repeating-linear-gradient(
                to right,
                rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px,
                transparent 1px, transparent 6px
            ),
            linear-gradient(to right, rgba(120, 120, 120, 0.5) var(--fill), #1c1c1c var(--fill));
        box-shadow:
            inset 0 0 0 1px rgba(0,0,0,0.6),
            inset 0 1px 3px rgba(0,0,0,0.4);
    }
    .progress-container .slider::-moz-range-thumb {
        width: 3px;
        height: 100%;
        border-radius: 1px;
        border: none;
        background: rgba(255, 255, 220, 0.95);
        box-shadow: 0 0 5px rgba(255,255,200,0.7);
    }

    .waveform-canvas {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: 2;
        border-radius: 2px;
    }

    .skip-marker {
        position: absolute;
        top: 0;
        width: 2px;
        height: 100%;
        background: rgba(255, 255, 200, 0.9);
        box-shadow: 0 0 3px rgba(255,255,150,0.8);
        pointer-events: none;
        border-radius: 1px;
        z-index: 3;
    }
    .vol-wrap, .speed-wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
    }

    .slider-track-wrap {
        position: relative;
        display: flex;
        align-items: center;
        width: 80px;
        overflow: hidden;
    }

    .volume-slider { width: 80px; }
    .speed-slider  { width: 80px; }

    /* dark semi-transparent screen — glow bleeds through */
    .volume-slider, .speed-slider {
        position: relative;
        z-index: 2;
    }
    .volume-slider::-webkit-slider-runnable-track,
    .speed-slider::-webkit-slider-runnable-track {
        height: 20px;
        border-radius: 2px;
        background:
            repeating-linear-gradient(
                to right,
                rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px,
                transparent 1px, transparent 6px
            ),
            linear-gradient(to right, rgba(120, 120, 120, 0.5) var(--fill), #1c1c1c var(--fill));
        box-shadow:
            inset 0 0 0 1px rgba(0,0,0,0.6),
            inset 0 1px 3px rgba(0,0,0,0.4);
    }
    .volume-slider::-moz-range-track,
    .speed-slider::-moz-range-track {
        height: 20px;
        border-radius: 2px;
        background:
            repeating-linear-gradient(
                to right,
                rgba(0,0,0,0.22) 0px, rgba(0,0,0,0.22) 1px,
                transparent 1px, transparent 6px
            ),
            linear-gradient(to right, rgba(120, 120, 120, 0.5) var(--fill), #1c1c1c var(--fill));
        box-shadow:
            inset 0 0 0 1px rgba(0,0,0,0.6),
            inset 0 1px 3px rgba(0,0,0,0.4);
    }

    /* LCD overlay — sits on top of the dark screen */
    .track-glow {
        position: absolute;
        left: 5px;
        right: 5px;
        top: 50%;
        transform: translateY(-50%);
        z-index: 3;
        pointer-events: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        color: #fff;
        text-shadow:
            0 0 2px #fff,
            0 0 6px rgba(255, 70, 70, 1),
            0 0 14px rgba(210, 0, 0, 0.75);
    }
    .glow-label {
        font-size: 9px;
        font-weight: 600;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        opacity: 0.65;
    }
    .glow-value {
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.04em;
    }
    .glow-reset {
        pointer-events: auto;
        cursor: pointer;
    }
    .glow-reset:hover {
        text-decoration: underline;
    }
    .speed-wrap .track-glow {
        text-shadow:
            0 0 2px #fff,
            0 0 6px rgba(70, 255, 100, 1),
            0 0 14px rgba(0, 200, 50, 0.75);
    }


    .nav-btns {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
        padding: 12px 0;
    }

    .ctrl-btn {
        height: 30px;
        padding: 0 12px;
        border: 1px solid #111;
        border-radius: 3px;
        cursor: pointer;
        background: linear-gradient(to bottom, #4a4a4a 0%, #252525 100%);
        color: white;
        font-size: 14px;
        line-height: 1;
        box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.10),
            0 2px 4px rgba(0,0,0,0.45),
            0 1px 0 rgba(255,255,255,0.08);
        text-shadow: 0 1px 2px rgba(0,0,0,0.6);
        transition: background 0.1s, box-shadow 0.1s;
    }
    .ctrl-btn:hover {
        background: linear-gradient(to bottom, #5a5a5a 0%, #333 100%);
        box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.13),
            0 3px 6px rgba(0,0,0,0.5),
            0 1px 0 rgba(255,255,255,0.08);
    }
    .ctrl-btn:active {
        background: linear-gradient(to bottom, #1e1e1e 0%, #3a3a3a 100%);
        box-shadow:
            inset 0 2px 5px rgba(0,0,0,0.55),
            0 1px 0 rgba(255,255,255,0.06);
        transform: translateY(1px);
    }
    .ctrl-btn.library-btn {
        width: 36px;
        padding: 0;
    }

    @media (max-width: 700px) {
        .player-bar {
            grid-template-columns: minmax(120px, 180px) 1fr auto;
            gap: 10px;
            padding: 10px 12px;
        }
        .title, .artist { font-size: 12px; }
        .volume-slider { width: 60px; }
    }
    @media (max-width: 550px) {
        .player-bar {
            grid-template-columns: 1fr auto;
            grid-template-rows: auto auto;
            gap: 6px;
        }
        .now-playing { grid-column: 1 / -1; }
        .controls { grid-column: 1; }
        .nav-btns { grid-column: 2; align-self: center; }
        .volume-slider { display: none; }
    }
</style>
