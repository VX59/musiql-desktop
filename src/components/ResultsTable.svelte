<script>
    import { onMount, onDestroy } from 'svelte';
    import { playRecord, queue } from '../stores/player.js';
    import { addToLibrary, removeFromLibrary } from '../api/musiql.js';

    export let results = [];
    export let resultCount = 0;
    export let onAlbumClick = null;
    export let onArtistClick = null;
    // (row) => void: show tracks that sound like this one. No button if unset.
    export let onLike = null;

    // Infinite scroll: onLoadMore() is called when the end of the list comes
    // near while hasMore is set; the parent appends the next page to results.
    export let hasMore = false;
    export let onLoadMore = null;

    let rows = [];
    $: rows = results.map(r => ({ ...r }));

    let sentinel;
    let observer;

    // The nearest ancestor that scrolls, so the observer's margin applies to it.
    function scrollParent(el) {
        for (let p = el.parentElement; p; p = p.parentElement) {
            if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return p;
        }
        return null;
    }

    onMount(() => {
        observer = new IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && hasMore) onLoadMore?.();
        }, { root: scrollParent(sentinel), rootMargin: '0px 0px 600px 0px' });
        observer.observe(sentinel);
    });
    onDestroy(() => observer?.disconnect());

    // Re-observe after each page: if the end is still in view (the page did
    // not fill the panel) the observer reports it again and the next page loads.
    $: if (observer && sentinel) {
        rows;
        hasMore;
        observer.unobserve(sentinel);
        observer.observe(sentinel);
    }

    function handleQueue(e, record) {
        e.stopPropagation();
        queue.update(q => [record, ...q]);
    }

    async function handleLibraryToggle(e, record, i) {
        e.stopPropagation();
        if (rows[i].in_library) {
            await removeFromLibrary(record.uri);
            rows[i] = { ...rows[i], in_library: false };
        } else {
            await addToLibrary(record.uri);
            rows[i] = { ...rows[i], in_library: true };
        }
        // rows are rebuilt from results when a page is appended; keep the toggle.
        results[i].in_library = rows[i].in_library;
        rows = [...rows];
    }
</script>

{#if resultCount > 0}
    <div class="result-header">{resultCount} Results</div>
{/if}
<div class="results-scroll">
    <table class="results-table">
        <thead>
            <tr>
                <th class="col-img"></th>
                <th>Artist</th>
                <th>Title</th>
                <th>Album</th>
                <th>Added By</th>
                <th>Actions</th>
            </tr>
        </thead>
        <tbody>
            {#each rows as row, i}
                <tr class="tablulated-result" on:click={() => playRecord(row, rows)}>
                    <td class="col-img">
                        {#if row.preview_url}
                            <img class="preview-img" src={row.preview_url} alt="" />
                        {:else}
                            <div class="preview-img preview-placeholder"></div>
                        {/if}
                    </td>
                    <td class="result-artist">
                      {#each row.artists as artist, ai}
                        {#if onArtistClick}
                          <button class="album-link" on:click={(e) => { e.stopPropagation(); onArtistClick(artist.uri); }}>{artist.name}</button>
                        {:else}
                          {artist.name}
                        {/if}{#if ai < row.artists.length - 1}, {/if}
                      {/each}
                    </td>
                    <td class="result-title">{row.title}</td>
                    <td class="result-album">
                        {#if onAlbumClick && row.album_uri}
                            <button class="album-link" on:click={(e) => { e.stopPropagation(); onAlbumClick(row.album_uri); }}>{row.album}</button>
                        {:else}
                            {row.album}
                        {/if}
                    </td>
                    <td>{row.added_by}</td>
                    <td class="button-col">
                        {#if onLike}
                            <button on:click={(e) => { e.stopPropagation(); onLike(row); }}>like</button>
                        {/if}
                        <button on:click={(e) => handleQueue(e, row)}>queue</button>
                        <button class="library-btn" on:click={(e) => handleLibraryToggle(e, row, i)}>
                            {row.in_library ? '-' : '+'}
                        </button>
                    </td>
                </tr>
            {/each}
        </tbody>
    </table>
    <div class="scroll-sentinel" bind:this={sentinel}></div>
</div>

<style>
    .result-header {
        font-size: 14px;
        font-weight: 600;
        margin-bottom: 8px;
    }
    .results-scroll {
        height: 100%;
    }
    .scroll-sentinel {
        height: 1px;
    }
    .results-table {
        width: 100%;
        border-collapse: collapse;
    }
    .results-table thead th {
        text-align: left;
        padding: 8px;
        font-size: 12px;
        color: #666;
        font-weight: 600;
        background: #f7f7f5;
    }
    .tablulated-result {
        cursor: pointer;
    }
    .tablulated-result:hover {
        background: #e9e9e7;
    }
    .tablulated-result:hover td {
        box-shadow: inset 0 2px 4px rgba(0,0,0,0.08), 1px 0 0 rgba(0,0,0,0.09);
    }
    .tablulated-result:hover td:last-child {
        box-shadow: inset 0 2px 4px rgba(0,0,0,0.08);
    }
    .tablulated-result td {
        padding: 6px 8px;
        vertical-align: middle;
    }
    .col-img {
        width: 40px;
        padding: 4px 4px 4px 8px;
    }
    .preview-img {
        display: block;
        width: 32px;
        height: 32px;
        border-radius: 2px;
        object-fit: cover;
    }
    .preview-placeholder {
        background: #ddd;
    }
    .result-artist { width: 15%; }
    .result-title { width: 30%; }
    .result-album { width: 30%; }
    .button-col {
        white-space: nowrap;
        display: flex;
        align-items: center;
        gap: 3px;
    }
    .button-col button {
        width: 70px;
        padding: 6px 10px;
        border: 1px solid #111;
        border-radius: 2px;
        cursor: pointer;
        background: linear-gradient(to bottom, #4a4a4a 0%, #252525 100%);
        color: white;
        font-size: 13px;
        box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.10),
            0 2px 4px rgba(0,0,0,0.45),
            0 1px 0 rgba(255,255,255,0.08);
        text-shadow: 0 1px 2px rgba(0,0,0,0.6);
        transition: background 0.1s, box-shadow 0.1s;
    }
    .button-col button.library-btn {
        width: 36px;
    }
    .button-col button:hover {
        background: linear-gradient(to bottom, #5a5a5a 0%, #333 100%);
        box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.13),
            0 3px 6px rgba(0,0,0,0.5),
            0 1px 0 rgba(255,255,255,0.08);
    }
    .button-col button:active {
        background: linear-gradient(to bottom, #1e1e1e 0%, #3a3a3a 100%);
        box-shadow: inset 0 2px 5px rgba(0,0,0,0.55), 0 1px 0 rgba(255,255,255,0.06);
        transform: translateY(1px);
    }
    .album-link {
        background: none;
        border: none;
        padding: 0;
        font-size: inherit;
        color: inherit;
        cursor: pointer;
        text-decoration: underline;
        text-decoration-color: transparent;
        transition: text-decoration-color 0.15s;
    }
    .album-link:hover {
        text-decoration-color: currentColor;
    }
</style>
