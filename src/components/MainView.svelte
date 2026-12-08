<script context="module">
    // single active natural-language search; aborted before a new one starts
    let nlController = null;
</script>

<script>
    import { onMount, onDestroy } from 'svelte';
    import { get } from 'svelte/store';
    import { searchAdvanced, streamNLSearch, getAlbum, getArtist, likeTrack, likeSeeds } from '../api/musiql.js';
    import { currentHistId, getProgress, playNow, queueFront } from '../stores/player.js';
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
    // Set on /like results: { seed, alternatives, untagged } (like_api.py).
    $: like = searchResults?.like ?? null;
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
    // Handed to AddMusicModal when a search misses the library, so the same
    // query is also run against Spotify: { term, id }.
    let addMusicPrefill = null;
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
        pageTerm = '/library';
        searchResults = await searchAdvanced('/library', 0, 0);
    }

    // The search whose results are showing, re-sent with next_cursor to fetch
    // the next page as the list scrolls (deterministic searches only).
    let pageTerm = null;
    let loadingMore = false;

    async function loadMore() {
        const current = searchResults;
        const cursor = current?.next_cursor;
        if (!cursor || loadingMore) return;
        loadingMore = true;
        try {
            const res = await searchAdvanced(pageTerm, 0, 0, cursor);
            // A new search replaced these results while the page loaded.
            if (searchResults !== current) return;
            const results = [...current.results, ...res.results];
            searchResults = { ...current, results, num_results: results.length, next_cursor: res.next_cursor };
        } catch (err) {
            showToast(`Loading more failed: ${err.message}`, 'error');
        } finally {
            loadingMore = false;
        }
    }

    async function handleSearch(term) {
        if (!term) return;
        abortNL();
        missTerm = null;
        let res;
        try {
            res = await searchAdvanced(term, get(currentHistId), getProgress());
        } catch (err) {
            showToast(`Search failed: ${err.message}`, 'error');
            return;
        }
        if (res.like) showLikeNotes(res.like, term);
        // "/find <text>" searches the library without the LLM; on no match it
        // falls back to Spotify in the add music panel.
        const findMiss = res.find && res.num_results === 0 && !!res.find_query;
        if (findMiss) {
            openAddMusicSearch(res.find_query);
            showToast(`"${res.find_query}" isn't in the library. Searching Spotify…`);
        }
        searchResults = res;
        pageTerm = term;
        lastTerm = term;
        // "/play <search>" and "/queue <search>" come back with the prefix
        // stripped in nl_query and `action` set; an LLM answer gets the action
        // as its trigger and is handled when it arrives.
        if (res.nl_fallback) {
            // A plain search that matched nothing: the music may not be added
            // yet, so offer a Spotify lookup (it only runs if clicked).
            if (res.nl_reason === 'no_match' && !res.then_like) missTerm = res.nl_query ?? term;
            startNL(res.nl_query ?? term, res.nl_reason, {
                action: res.action, thenLike: res.then_like, scope: res.nl_scope,
            });
        }
        // "/play /find x" with no hits fell back to Spotify, and a /like with
        // no results already explained why: nothing to play, no second toast.
        else if (res.action && !findMiss && !(res.like && res.num_results === 0)) {
            const text = applyAction(res.action, res.results ?? []);
            showToast(text || 'Nothing found.');
        }
    }

    // ---- /like ----

    function artistNames(row) {
        return (row?.artists ?? []).map(a => a.name).join(', ');
    }

    function showLikeNotes(likeInfo, term) {
        if (!likeInfo.seed) {
            showToast(`No song matches "${term.replace(/^\/like\s*/i, '')}".`);
        } else if (likeInfo.untagged) {
            showToast(`${likeInfo.seed.title} isn't tagged yet, so there's nothing to compare it to.`);
        }
    }

    // Neighbours of `row`. `alternatives` is kept for the "not this one?"
    // switcher: from the row like button there are none.
    async function likeFrom(row, alternatives = []) {
        abortNL();
        currentArtist = null;
        currentAlbum = null;
        let res;
        try {
            res = await likeTrack(row.uri);
        } catch (err) {
            showToast(`Like failed: ${err.message}`, 'error');
            return;
        }
        searchResults = { ...res, like: { ...res.like, alternatives } };
        lastTerm = '';
        showLikeNotes(res.like, row.title);
    }

    // Natural-language /like: the LLM's tracks are the seeds, averaged.
    async function likeFromSeeds(seeds, action, isCurrent) {
        if (seeds.length === 0) {
            showToast('Nothing found to start from.');
            return;
        }
        let res;
        try {
            res = await likeSeeds(seeds.map(t => t.uri));
        } catch (err) {
            if (isCurrent()) showToast(`Like failed: ${err.message}`, 'error');
            return;
        }
        if (!isCurrent()) return;
        searchResults = res;
        if (res.like.untagged) {
            showToast("None of those songs are tagged yet, so there's nothing to compare them to.");
            return;
        }
        const added = action ? applyAction(action, res.results ?? []) : '';
        showToast(added || `${res.num_results} songs like ${seedSummary(res.like.seeds)}.`);
    }

    // "A, B, C + 2 more"
    function seedSummary(seeds) {
        const names = seeds.slice(0, 3).map(s => s.title).join(', ');
        return seeds.length > 3 ? `${names} + ${seeds.length - 3} more` : names;
    }

    // Swap the seed for one of the other matches; the old seed joins the list
    // so the user can switch back.
    function switchSeed(alt) {
        likeFrom(alt, [like.seed, ...like.alternatives.filter(a => a.uri !== alt.uri)]);
    }

    // The last search that matched nothing in the library, offered as a
    // "Find on Spotify" button; cleared by the next search.
    let missTerm = null;

    function openAddMusicSearch(term) {
        addMusicOpen = true;
        addMusicPrefill = { term, id: (addMusicPrefill?.id ?? 0) + 1 };
    }

    // "play": replace what's playing with the first track, the rest up next.
    // "queue": put all of them up next without interrupting playback.
    // Returns a toast line, or '' if there was nothing to do.
    function applyAction(action, tracks) {
        if (tracks.length === 0) return '';
        if (action === 'queue') {
            queueFront(tracks);
            return tracks.length > 1 ? `Queued ${tracks.length} songs.` : `Queued ${tracks[0].title}.`;
        }
        playNow(tracks).catch((err) => {
            console.error('[search] playback failed', err);
            showToast('Could not start playback.', 'error');
        });
        return `Playing ${tracks[0].title}` + (tracks.length > 1 ? ` + ${tracks.length - 1} queued.` : '.');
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
        sample_from_my_model: () => 'asking your recommendation model…',
        get_my_past_searches: () => 'checking your past searches…',
        get_my_history:       () => 'searching your history…',
        get_last_played:      () => 'checking what you last played…',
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

    // Bumped whenever a search is started or cancelled. Work that outlives the
    // NL stream (the /like call made with the LLM's tracks) checks it instead
    // of nlController, which is cleared as soon as the stream closes.
    let searchGen = 0;

    function abortNL() {
        searchGen++;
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

    // opts.action: play or queue the answer (defaults to the trigger, which is
    // the action for "/play <nl>"). opts.thenLike: the answer is seeds for
    // /like, so show (and act on) the tracks that sound like them instead.
    // opts.scope: "history" (from /history) limits the answer to songs the
    // user has played; anything else searches the whole catalog.
    async function startNL(term, trigger, opts = {}) {
        abortNL();
        const controller = new AbortController();
        nlController = controller;
        const isCurrent = () => nlController === controller;
        const gen = searchGen;
        const isSameSearch = () => searchGen === gen;

        nlActive = true;
        nlStatus = opts.thenLike ? 'Asking for songs to start from…'
            : trigger === 'no_match' ? 'No exact matches, asking…' : 'Asking…';
        // /play and /queue act on the answer; every other trigger just lists it.
        const action = opts.action ?? (trigger === 'play' || trigger === 'queue' ? trigger : null);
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
                if (opts.thenLike) {
                    likeFromSeeds(tracks, action, isSameSearch);
                    console.debug('[nl-search] trace', data?.trace);
                    return;
                }
                searchResults = { results: tracks, num_results: tracks.length, nl_fallback: true };
                const added = action ? applyAction(action, tracks) : '';
                showToast(`${added} ${data?.reason ?? ''}`.trim() || 'Nothing found.');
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
            await streamNLSearch(term, trigger, {
                signal: controller.signal, onEvent, scope: opts.scope,
            });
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
                <AlbumPage album={currentAlbum} onBack={() => currentAlbum = null} onArtistClick={navigateToArtist} onLike={likeFrom} />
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
                        {#if panel.id === 'addMusic'}<AddMusicModal prefill={addMusicPrefill} />{/if}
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
                    {#if panel.id === 'addMusic'}<AddMusicModal prefill={addMusicPrefill} />{/if}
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
                        {#if missTerm}
                            <div class="nl-bar">
                                <span class="nl-status">Not in the library.</span>
                                <button class="nl-btn" on:click={() => openAddMusicSearch(missTerm)}>Find “{missTerm}” on Spotify</button>
                            </div>
                        {/if}
                        {#if like?.seed}
                            <div class="like-bar">
                                {#if like.seeds?.length > 1}
                                    <span class="like-seed" title={like.seeds.map(s => `${s.title} · ${artistNames(s)}`).join('\n')}>Similar to <strong>{seedSummary(like.seeds)}</strong></span>
                                {:else}
                                    <span class="like-seed">Similar to <strong>{like.seed.title}</strong>{#if artistNames(like.seed)} · {artistNames(like.seed)}{/if}</span>
                                {/if}
                                {#if like.alternatives.length > 0}
                                    <span class="like-alt-label">not this one?</span>
                                    {#each like.alternatives as alt (alt.uri)}
                                        <button class="nl-btn" on:click={() => switchSeed(alt)}>{alt.title}{#if artistNames(alt)} · {artistNames(alt)}{/if}</button>
                                    {/each}
                                {/if}
                            </div>
                        {/if}
                        {#if searchResults}
                            <ResultsTable results={searchResults.results} resultCount={searchResults.total_results ?? searchResults.num_results} hasMore={!!searchResults.next_cursor} onLoadMore={loadMore} onAlbumClick={navigateToAlbum} onArtistClick={navigateToArtist} onLike={likeFrom} />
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
<Player onLike={likeFrom} onArtistClick={navigateToArtist} onAlbumClick={navigateToAlbum} />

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
    .like-bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        margin-bottom: 8px;
        font-size: 13px;
    }
    .like-seed { margin-right: 6px; }
    .like-alt-label { color: #888; }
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
