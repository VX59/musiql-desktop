<script context="module">
    // single active natural-language search; aborted before a new one starts
    let nlController = null;
</script>

<script>
    import { onMount, onDestroy } from 'svelte';
    import { get } from 'svelte/store';
    import { searchAdvanced, streamNLSearch, getAlbum, getArtist } from '../api/musiql.js';
    import { currentHistId, getProgress, playNow } from '../stores/player.js';
    import SearchBar from './SearchBar.svelte';
    import ResultsTable from './ResultsTable.svelte';
    import QueueModal from './QueueModal.svelte';
    import AddMusicModal from './AddMusicModal.svelte';
    import UploadsModal from './UploadsModal.svelte';
    import NavBar from './NavBar.svelte';
    import Player from './Player.svelte';
    import AlbumPage from './AlbumPage.svelte';
    import ArtistPage from './ArtistPage.svelte';
    import FullscreenPlayer from './FullscreenPlayer.svelte';

    let searchResults = null;
    let currentAlbum = null;
    let currentArtist = null;

    async function navigateToAlbum(albumUri) {
        currentAlbum = await getAlbum(albumUri);
        currentArtist = null;
    }

    async function navigateToArtist(artistUri) {
        currentArtist = await getArtist(artistUri);
        currentAlbum = null;
    }
    let queueOpen = false;
    let addMusicOpen = false;
    let uploadsOpen = false;
    let libraryOpen = true;
    let containerEl;

    // heights[id] = explicit px height; null = use default min-height
    let heights = {};
    let activeDrag = null; // { topId, bottomId, startY, startTopH, startBottomH }

    $: panels = [
        uploadsOpen   && { id: 'uploads',  defaultH: 280 },
        addMusicOpen  && { id: 'addMusic', defaultH: 280 },
        queueOpen     && { id: 'queue',    defaultH: 280 },
        libraryOpen   && { id: 'library',  defaultH: 320 },
    ].filter(Boolean);

    function toggleLibrary() {
        if (currentArtist || currentAlbum) {
            currentArtist = null;
            currentAlbum = null;
            libraryOpen = true;
        } else {
            libraryOpen = !libraryOpen;
        }
    }

    function startDrag(e, topId, bottomId) {
        e.preventDefault();
        const topEl    = containerEl.querySelector(`[data-panel="${topId}"]`);
        const bottomEl = containerEl.querySelector(`[data-panel="${bottomId}"]`);
        activeDrag = {
            topId, bottomId,
            startY:      e.clientY,
            startTopH:   topEl.getBoundingClientRect().height,
            startBottomH: bottomEl.getBoundingClientRect().height,
        };
    }

    function onMouseMove(e) {
        if (!activeDrag) return;
        const dy = e.clientY - activeDrag.startY;
        heights = {
            ...heights,
            [activeDrag.topId]:    Math.max(80, activeDrag.startTopH + dy),
            [activeDrag.bottomId]: Math.max(80, activeDrag.startBottomH - dy),
        };
    }

    function stopDrag() { activeDrag = null; }

    // Reset stored heights for panels that close so they get defaults when reopened
    $: if (!addMusicOpen) { const { addMusic, ...rest } = heights; heights = rest; }
    $: if (!queueOpen)    { const { queue,    ...rest } = heights; heights = rest; }
    $: if (!uploadsOpen)  { const { uploads,  ...rest } = heights; heights = rest; }
    $: if (!libraryOpen) { const { library: _l, ...rest } = heights; heights = rest; }
    // When library is the only open panel, let it fill the page
    $: if (!addMusicOpen && !queueOpen && !uploadsOpen) { const { library: _l, ...rest } = heights; heights = rest; }

    async function loadLibrary() {
        currentArtist = null;
        currentAlbum = null;
        searchResults = await searchAdvanced('/library', 0, 0);
    }

    async function handleSearch(term) {
        if (!term) return;
        abortNL();
        const res = await searchAdvanced(term, get(currentHistId), getProgress());
        searchResults = res;
        lastTerm = term;
        if (res.nl_fallback) startNL(term, res.nl_reason);
    }

    // ---- natural-language search ----

    const TOOL_PHRASES = {
        search_tracks:        (a) => a?.query ? `searching tracks for "${a.query}"…` : 'searching tracks…',
        search_artists:       (a) => a?.query ? `searching artists for "${a.query}"…` : 'searching artists…',
        search_albums:        (a) => a?.query ? `searching albums for "${a.query}"…` : 'searching albums…',
        get_album_tracks:     () => 'looking through an album…',
        get_artist_tracks:    () => 'looking through an artist…',
        get_recently_added:   () => 'checking recently added…',
        get_my_library:       () => 'searching your library…',
        get_my_history:       () => 'searching your history…',
        get_last_played:      () => 'checking what you last played…',
        sample_from_my_model: () => 'asking your recommendation model…',
        get_my_past_searches: () => 'checking your past searches…',
    };

    let lastTerm = '';
    let nlActive = false;
    let nlStatus = '';
    let nlProgress = '';
    let toast = null;
    let toastTimer = null;

    $: canAskInstead = !nlActive
        && lastTerm && !lastTerm.startsWith('/')
        && searchResults && !searchResults.nl_fallback
        && searchResults.results?.length > 0;

    function showToast(text, kind = 'info') {
        clearTimeout(toastTimer);
        toast = { text, kind };
        toastTimer = setTimeout(() => (toast = null), kind === 'error' ? 8000 : 6000);
    }

    function abortNL() {
        if (nlController) nlController.abort();
        nlController = null;
        nlActive = false;
        nlStatus = '';
        nlProgress = '';
    }

    function progressPhrase(data) {
        const fn = TOOL_PHRASES[data?.tool];
        return fn ? fn(data.args) : 'thinking…';
    }

    async function startNL(term, trigger) {
        abortNL();
        const controller = new AbortController();
        nlController = controller;
        const isCurrent = () => nlController === controller;

        nlActive = true;
        nlStatus = trigger === 'no_match' ? 'No exact matches, asking…' : 'Asking…';
        nlProgress = '';
        let finished = false;

        function onEvent(event, data) {
            if (!isCurrent()) return;
            if (event === 'queued') {
                nlProgress = data?.position > 0 ? `waiting in line (${data.position} ahead)…` : '';
            } else if (event === 'progress') {
                nlProgress = progressPhrase(data);
            } else if (event === 'result') {
                finished = true;
                const tracks = data?.tracks ?? [];
                playNow(tracks).catch((err) => {
                    console.error('[nl-search] playback failed', err);
                    showToast('Could not start playback.', 'error');
                });
                if (trigger !== 'ask_instead') {
                    searchResults = { results: tracks, num_results: tracks.length, nl_fallback: true };
                }
                const added = tracks.length > 0
                    ? `Playing ${tracks[0].title}` + (tracks.length > 1 ? ` + ${tracks.length - 1} queued. ` : '. ')
                    : '';
                showToast(`${added}${data?.reason ?? ''}`.trim() || 'Nothing found.');
                console.debug('[nl-search] trace', data?.trace);
            } else if (event === 'error') {
                finished = true;
                showToast(data?.message ?? 'Search failed.', 'error');
                console.debug('[nl-search] error trace', data?.code, data?.trace);
            } else if (event === 'cancelled') {
                finished = true;
            }
        }

        try {
            await streamNLSearch(term, trigger, { signal: controller.signal, onEvent });
            if (!finished && isCurrent()) showToast('Search ended unexpectedly.', 'error');
        } catch (err) {
            if (err?.name === 'AbortError' || !isCurrent()) return;
            const msg = err?.status === 503
                ? 'Search assistant is busy or unavailable, try again shortly.'
                : `Search failed: ${err?.message ?? err}`;
            showToast(msg, 'error');
        } finally {
            if (isCurrent()) {
                nlController = null;
                nlActive = false;
                nlStatus = '';
                nlProgress = '';
            }
        }
    }

    onMount(() => {
        window.library = loadLibrary;
        loadLibrary();
    });

    onDestroy(() => {
        abortNL();
        clearTimeout(toastTimer);
    });
</script>

<svelte:window on:mousemove={onMouseMove} on:mouseup={stopDrag} />

<div class="page">
    <NavBar
        onLibrary={toggleLibrary}
        onQueue={() => { if (!queueOpen) { currentArtist = null; currentAlbum = null; } queueOpen = !queueOpen; }}
        onAddMusic={() => { if (!addMusicOpen) { currentArtist = null; currentAlbum = null; } addMusicOpen = !addMusicOpen; }}
        onUploads={() => { if (!uploadsOpen) { currentArtist = null; currentAlbum = null; } uploadsOpen = !uploadsOpen; }}
        {libraryOpen}
        {queueOpen}
        {addMusicOpen}
        {uploadsOpen}
    />
    <div class="container" bind:this={containerEl}>
        {#if currentArtist}
            <div class="card card-fill">
                <ArtistPage artist={currentArtist} onBack={() => currentArtist = null} onAlbumClick={navigateToAlbum} />
            </div>
        {:else if currentAlbum}
            <div class="card card-fill">
                <AlbumPage album={currentAlbum} onBack={() => currentAlbum = null} onArtistClick={navigateToArtist} />
            </div>
        {:else if !libraryOpen}
            <div class="player-view">
                {#each panels as panel, i}
                    <div
                        class="card"
                        data-panel={panel.id}
                        style={heights[panel.id] != null
                            ? `height: ${heights[panel.id]}px`
                            : `height: ${panel.defaultH}px`}
                    >
                        {#if panel.id === 'addMusic'}<AddMusicModal />{/if}
                        {#if panel.id === 'queue'}<QueueModal onAlbumClick={navigateToAlbum} onArtistClick={navigateToArtist} />{/if}
                        {#if panel.id === 'uploads'}<UploadsModal />{/if}
                    </div>
                    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
                    <hr
                        class="drag-handle"
                        class:active={activeDrag?.topId === panel.id}
                        aria-label="Resize panels"
                        on:mousedown={(e) => startDrag(e, panel.id, panels[i + 1].id)}
                    />
                {/each}
                <FullscreenPlayer onArtistClick={navigateToArtist} onAlbumClick={navigateToAlbum} />
            </div>
        {:else}
            {#each panels as panel, i}
                <div
                    class="card"
                    class:card-fill={panel.id === 'library' && heights[panel.id] == null}
                    data-panel={panel.id}
                    style={heights[panel.id] != null
                        ? `height: ${heights[panel.id]}px`
                        : panel.id !== 'library' ? `height: ${panel.defaultH}px` : ''}
                >
                    {#if panel.id === 'addMusic'}<AddMusicModal />{/if}
                    {#if panel.id === 'queue'}<QueueModal onAlbumClick={navigateToAlbum} onArtistClick={navigateToArtist} />{/if}
                    {#if panel.id === 'uploads'}<UploadsModal />{/if}
                    {#if panel.id === 'library'}
                        <SearchBar onSearch={handleSearch} />
                        {#if nlActive}
                            <div class="nl-bar">
                                <span class="nl-status">{nlStatus}</span>
                                {#if nlProgress}<span class="nl-progress">{nlProgress}</span>{/if}
                                <button class="nl-btn" on:click={abortNL}>cancel</button>
                            </div>
                        {:else if canAskInstead}
                            <div class="nl-bar">
                                <button class="nl-btn" on:click={() => startNL(lastTerm, 'ask_instead')}>Ask instead</button>
                            </div>
                        {/if}
                        {#if searchResults}
                            <ResultsTable results={searchResults.results} resultCount={searchResults.num_results} onAlbumClick={navigateToAlbum} onArtistClick={navigateToArtist} />
                        {/if}
                    {/if}
                </div>
                {#if i < panels.length - 1}
                    <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
                    <hr
                        class="drag-handle"
                        class:active={activeDrag?.topId === panel.id}
                        aria-label="Resize panels"
                        on:mousedown={(e) => startDrag(e, panel.id, panels[i + 1].id)}
                    />
                {/if}
            {/each}
        {/if}
    </div>
</div>
{#if toast}
    <div class="toast" class:toast-error={toast.kind === 'error'} role="status">
        {toast.text}
        <button class="toast-close" aria-label="Dismiss" on:click={() => (toast = null)}>×</button>
    </div>
{/if}
<Player onQueue={() => (queueOpen = !queueOpen)} {queueOpen} onArtistClick={navigateToArtist} onAlbumClick={navigateToAlbum} />

<style>
    .page {
        display: flex;
        flex-direction: column;
        height: calc(100vh - 60px);
    }
    .container {
        flex: 1;
        display: flex;
        flex-direction: column;
        padding: 0 16px 0 16px;
        min-height: 0;
        overflow-y: auto;
    }
    .card {
        flex-shrink: 0;
        background: #fff;
        border-radius: 6px;
        box-shadow: 0 2px 12px rgba(0, 0, 0, 0.08);
        padding: 16px;
        overflow-y: auto;
        overflow-x: hidden;
    }
    .card-fill {
        flex: 1 0 320px;
        min-height: 200px;
    }
    hr.drag-handle {
        flex-shrink: 0;
        height: 2px;
        margin: 4px 0;
        border: none;
        border-radius: 1px;
        background: #e8e8e8;
        cursor: row-resize;
        transition: background 0.15s, height 0.1s;
    }
    hr.drag-handle:hover, hr.drag-handle.active {
        height: 3px;
        background: #bbb;
    }
    .nl-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: -4px 0 10px;
        font-size: 13px;
        color: #555;
    }
    .nl-status {
        font-weight: 600;
        color: #333;
    }
    .nl-progress {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-style: italic;
    }
    .nl-btn {
        padding: 4px 10px;
        font-size: 12px;
        border: 1px solid #ccc;
        border-radius: 2px;
        background: #f6f6f6;
        cursor: pointer;
    }
    .nl-btn:hover {
        background: #eaeaea;
    }
    .toast {
        position: fixed;
        left: 50%;
        bottom: 84px;
        transform: translateX(-50%);
        max-width: min(560px, calc(100vw - 32px));
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px 14px;
        font-size: 13px;
        color: #fff;
        background: #252525;
        border-radius: 4px;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
        z-index: 1000;
    }
    .toast-error {
        background: #8a1f1f;
    }
    .toast-close {
        background: none;
        border: none;
        color: inherit;
        font-size: 16px;
        line-height: 1;
        cursor: pointer;
        padding: 0;
    }
    .player-view {
        flex: 1;
        display: flex;
        flex-direction: column;
        min-height: 0;
    }
</style>
