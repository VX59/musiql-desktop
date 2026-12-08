<script>
    import { tick } from 'svelte';

    export let onSearch;

    // Slash commands the backend understands. Typing one in full still works;
    // the menu lists them while the box holds just "/" and a partial name.
    const COMMANDS = [
        { cmd: '/play',    label: 'play',    hint: 'play the results' },
        { cmd: '/queue',   label: 'queue',   hint: 'put the results next in the queue' },
        { cmd: '/like',    label: 'like',    hint: 'songs that sound like a song, or a description' },
        { cmd: '/find',    label: 'find',    hint: 'search musiql, then Spotify' },
        { cmd: '/library', label: 'library', hint: 'search your library (or Enter for all of it)' },
        { cmd: '/history', label: 'history', hint: "search songs you've played (or Enter for all of them)" },
    ];
    const byCmd = Object.fromEntries(COMMANDS.map(c => [c.cmd, c]));

    // Words at the start of the box that become a command chip, once
    // followed by a space (or pasted with text after them). library and
    // history also become chips as soon as they are the whole text, since
    // they work alone.
    const VERB_TO_CMD = {
        'play': '/play', '/play': '/play', 'put on': '/play',
        'queue': '/queue', '/queue': '/queue',
        'like': '/like', '/like': '/like',
        'find': '/find', '/find': '/find',
        'library': '/library', 'my library': '/library', '/library': '/library',
        'history': '/history', 'my history': '/history', '/history': '/history',
    };
    const VERB_RE = /^(?:(put on|play|queue|like|find(?!\s+me(?![\w'-]))|\/play|\/queue|\/like|\/find)\s+|(my library|library|\/library|my history|history|\/history)(?:\s+|$))/i;
    // The same words with nothing required after them: while the text still
    // starts with one, a chip the user removed stays removed.
    const VERB_WORD_RE = /^(put on|play|queue|like|find|my library|library|my history|history|\/play|\/queue|\/like|\/find|\/library|\/history)(?![\w'-])/i;

    // A query is [action] [search command] <text>. Actions (play, queue) say
    // what to do with the results; search commands (like, find) say how to
    // find them. So an action chip can be followed by a search command chip:
    // "queue like rock with you", "play find thriller", "queue library chill",
    // "play history radiohead".
    const SEARCH_COMMANDS = ['/like', '/find', '/library', '/history'];
    const NEXT_AFTER = { '/play': SEARCH_COMMANDS, '/queue': SEARCH_COMMANDS };
    const ALL_CMDS = COMMANDS.map(c => c.cmd);
    // A command where a search belongs. "/play /find x", "/queue /like x" and
    // "/queue /library x" are allowed; "/play /find /library" and "/like /x"
    // are not. The backend rejects them too.
    const NESTED_RE = /^\/(?:play|queue)\s+(?!\/(?:find|like|library|history)(?:\s|$))\/|^\/(?:play|queue)\s+\/(?:find|like|library|history)\s+\/|^\/(?:like|find|library|history)\s+\//i;
    // "/play /library" with no search would play the whole library (and
    // "/play /history" everything you've played).
    const WHOLE_SCOPE_RE = /^\/(play|queue)\s+\/(library|history)\s*$/i;
    const PLACEHOLDERS = {
        '/play': 'What should play?',
        '/queue': 'What should go next in the queue?',
        '/like': 'A song, or describe it, e.g. “upbeat summer songs”',
        '/find': "What are you looking for? Spotify if it isn't here",
        '/library': 'Search your library, or press Enter to show all of it',
        '/history': "Songs you've played: search or describe them, e.g. “chill stuff from last month”",
    };

    let searchTerm = '';  // text after the chips
    let chips = [];       // [{ c: COMMANDS entry, source: the words it replaced }]
    let chipSuppressed = false;
    let inputEl;
    let active = 0;
    let menuDismissed = false;

    $: last = chips.at(-1)?.c ?? null;
    // Commands that may become the next chip.
    $: allowed = chips.length === 0 ? ALL_CMDS : (chips.length === 1 ? NEXT_AFTER[last.cmd] ?? [] : []);
    $: menuItems = /^\/\S*$/.test(searchTerm)
        ? COMMANDS.filter(c => allowed.includes(c.cmd) && c.cmd.startsWith(searchTerm.toLowerCase()))
        : [];
    $: menuOpen = menuItems.length > 0 && !menuDismissed;
    $: if (menuItems) active = 0;
    // Without a chip, the only command left to flag is one typed in full
    // with its slash.
    $: hint = chips.length === 0 && !menuOpen
        ? byCmd[searchTerm.trim().split(/\s/, 1)[0].toLowerCase()]?.hint
        : null;
    // Why the current text can't be sent, or null.
    $: blocked = (searchTerm, chips, blockReason(queryText()));

    function blockReason(q) {
        const whole = q.match(WHOLE_SCOPE_RE);
        if (whole) return `add a search to ${whole[1].toLowerCase()} from your ${whole[2].toLowerCase()}`;
        if (NESTED_RE.test(q)) return `can't ${last?.label ?? 'use'} a command`;
        return null;
    }

    // The text to send to the backend.
    function queryText() {
        const t = searchTerm.trim();
        return [...chips.map(ch => ch.c.cmd), t].join(' ').trim();
    }

    function handleInput() {
        menuDismissed = false;
        if (allowed.length === 0) return;
        if (!VERB_WORD_RE.test(searchTerm)) chipSuppressed = false;
        if (chipSuppressed) return;
        const m = searchTerm.match(VERB_RE);
        if (!m) return;
        const word = m[1] ?? m[2];
        const cmd = VERB_TO_CMD[word.toLowerCase()];
        if (!allowed.includes(cmd)) return;
        chips = [...chips, { c: byCmd[cmd], source: word }];
        searchTerm = searchTerm.slice(m[0].length);
    }

    // Remove chip i. The last chip turns back into the words it replaced, as
    // plain text that stays plain (for a song that really starts with "Play");
    // an earlier one is just dropped.
    async function removeChip(i) {
        const isLast = i === chips.length - 1;
        const source = chips[i].source;
        chips = chips.filter((_, j) => j !== i);
        if (!isLast) return;
        searchTerm = searchTerm ? `${source} ${searchTerm}` : source;
        chipSuppressed = true;
        await tick();
        inputEl.focus();
        inputEl.setSelectionRange(source.length, source.length);
    }

    function handleSearch() {
        menuDismissed = true;
        if (blocked) return;
        onSearch(queryText());
    }

    function choose(c) {
        chips = [...chips, { c, source: c.cmd }];
        searchTerm = '';
        inputEl.focus();
    }

    function handleKeydown(e) {
        if (menuOpen) {
            if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % menuItems.length; return; }
            if (e.key === 'ArrowUp')   { e.preventDefault(); active = (active - 1 + menuItems.length) % menuItems.length; return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(menuItems[active]); return; }
            if (e.key === 'Escape') { menuDismissed = true; return; }
        }
        if (e.key === 'Backspace' && chips.length > 0
            && inputEl.selectionStart === 0 && inputEl.selectionEnd === 0) {
            e.preventDefault();
            removeChip(chips.length - 1);
            return;
        }
        if (e.key === 'Enter') handleSearch();
    }
</script>

<div class="search-bar">
    <div class="input-wrap">
        {#each chips as ch, i}
            <span class="chip chip-{ch.c.label}" title="Will {ch.c.hint}. Backspace to remove">
                {ch.c.label}
                <button class="chip-x" tabindex="-1" aria-label="Remove {ch.c.label}" on:click={() => removeChip(i)}>×</button>
            </span>
        {/each}
        <input
            bind:this={inputEl}
            bind:value={searchTerm}
            type="text"
            placeholder={last
                ? PLACEHOLDERS[last.cmd]
                : 'Search titles, artists or albums, or just ask, e.g. “songs like Lately”. Start with play or queue to play or queue the results'}
            title="Type a name to search, or describe what you want to hear in plain words. Type / to see commands"
            role="combobox"
            aria-expanded={menuOpen}
            aria-controls="search-commands"
            aria-autocomplete="list"
            on:input={handleInput}
            on:blur={() => (menuDismissed = true)}
            on:keydown={handleKeydown}
        />
        {#if blocked}
            <span class="hint hint-error">{blocked}</span>
        {:else if hint}
            <span class="hint">↵ {hint}</span>
        {/if}
        {#if menuOpen}
            <ul class="menu" id="search-commands" role="listbox">
                {#each menuItems as c, i}
                    <li role="option" aria-selected={i === active}>
                        <button
                            tabindex="-1"
                            class:active={i === active}
                            on:mousedown|preventDefault={() => choose(c)}
                            on:mouseenter={() => (active = i)}
                        >
                            <span class="chip chip-{c.label}">{c.label}</span>
                            <span class="menu-hint">{c.hint}</span>
                        </button>
                    </li>
                {/each}
            </ul>
        {/if}
    </div>
    <button class="search-btn" on:click={handleSearch}>Search</button>
</div>

<style>
    .search-bar {
        display: flex;
        gap: 2px;
        width: 100%;
        margin-bottom: 12px;
    }
    .input-wrap {
        flex: 1;
        position: relative;
        display: flex;
        align-items: center;
        gap: 4px;
        padding-left: 6px;
        border: 1px solid #ddd;
        border-radius: 2px;
        background: #fff;
        transition: all 0.2s ease;
    }
    .input-wrap:focus-within {
        border-color: #666;
        box-shadow: 0 0 0 3px rgba(0, 0, 0, 0.08);
    }
    .input-wrap input {
        flex: 1;
        min-width: 0;
        padding: 10px 10px 10px 4px;
        font-size: 14px;
        border: none;
        outline: none;
        background: transparent;
    }
    .hint-error { color: #c00; }
    .hint {
        padding-right: 10px;
        font-size: 12px;
        color: #888;
        white-space: nowrap;
        pointer-events: none;
    }

    .chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 8px;
        border-radius: 10px;
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
        user-select: none;
    }
    .chip-play, .chip-queue, .chip-like, .chip-find, .chip-library, .chip-history {
        color: #fff;
        text-shadow: 0 1px 1px rgba(0, 0, 0, 0.25);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
    }
    .chip-play    { background: #16a34a; }
    .chip-queue   { background: #2563eb; }
    .chip-like    { background: #ea580c; }
    .chip-find    { background: #0d9488; }
    .chip-library { background: #9333ea; }
    .chip-history { background: #db2777; }
    .chip-x {
        padding: 0;
        border: none;
        background: none;
        color: inherit;
        font-size: 13px;
        line-height: 1;
        cursor: pointer;
        opacity: 0.6;
    }
    .chip-x:hover { opacity: 1; }

    .menu {
        position: absolute;
        top: calc(100% + 2px);
        left: -1px;
        right: -1px;
        z-index: 10;
        margin: 0;
        padding: 4px 0;
        list-style: none;
        background: #fff;
        border: 1px solid #ccc;
        border-radius: 2px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
    }
    .menu button {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 6px 10px;
        border: none;
        background: none;
        font-size: 13px;
        text-align: left;
        cursor: pointer;
    }
    .menu button.active { background: #efefed; }
    .menu-hint { color: #666; }

    .search-btn {
        padding: 10px;
        font-size: 14px;
        border: 1px solid #111;
        border-radius: 2px;
        cursor: pointer;
        background: linear-gradient(to bottom, #4a4a4a 0%, #252525 100%);
        color: white;
        box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.10),
            0 2px 4px rgba(0,0,0,0.45),
            0 1px 0 rgba(255,255,255,0.08);
        text-shadow: 0 1px 2px rgba(0,0,0,0.6);
        transition: background 0.1s, box-shadow 0.1s;
    }
    .search-btn:hover {
        background: linear-gradient(to bottom, #5a5a5a 0%, #333 100%);
        box-shadow:
            inset 0 1px 0 rgba(255,255,255,0.13),
            0 3px 6px rgba(0,0,0,0.5),
            0 1px 0 rgba(255,255,255,0.08);
    }
    .search-btn:active {
        background: linear-gradient(to bottom, #1e1e1e 0%, #3a3a3a 100%);
        box-shadow: inset 0 2px 5px rgba(0,0,0,0.55), 0 1px 0 rgba(255,255,255,0.06);
        transform: translateY(1px);
    }
</style>
