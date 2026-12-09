import { writable, get } from 'svelte/store';
import { logEngagement, serveMusic, sampleNext } from '../api/musiql.js';

export const queue = writable([]);
export const queueBacklog = writable([]);
export const currentHistId = writable(0);
export const currentTrack = writable(null);
export const lastUri = writable(null);
export const playHistory = writable([]);

let audioEl = null;
const QUEUE_SIZE = 10;

export function registerAudioElement(el) {
    audioEl = el;
}

export function queueFront(tracks) {
    if (!tracks || tracks.length === 0) return;
    queue.update(q => [...tracks, ...q]);
}

// Play the first track now and put the rest at the front of the queue,
// ahead of whatever was already queued.
export async function playNow(tracks) {
    if (!tracks || tracks.length === 0) return;
    const [first, ...rest] = tracks;
    queueFront(rest);
    await playRecord(first);
}

export function getProgress() {
    if (!audioEl || get(currentHistId) === 0) return 1.0;
    const track = get(currentTrack);
    const durMs = track?.duration_ms;
    if (durMs > 0) return Math.min(audioEl.currentTime / (durMs / 1000), 1.0);
    const dur = audioEl.duration;
    return dur > 0 ? audioEl.currentTime / dur : 1.0;
}

async function _loadAndPlay(record) {
    const histId = get(currentHistId);
    try {
        await logEngagement(histId, getProgress());
    } catch (err) {
        // Losing one engagement record shouldn't stop playback.
        console.error('[_loadAndPlay] logEngagement failed:', err);
    }

    const res = await serveMusic(record.uri);
    const newHistId = res.headers.get('X-history-id');
    currentHistId.set(newHistId ? parseInt(newHistId) : 0);
    currentTrack.set(record);
    lastUri.set(record.uri);

    if (res.headers.get('Content-Type') === 'application/json') {
        const { url } = await res.json();
        if (audioEl) {
            audioEl.src = url;
            audioEl.play().catch(err => {
                console.error('[_loadAndPlay] audio play() rejected:', err);
            });
        }
    }
}

export async function playRecord(record, contextTracks = null) {
    const current = get(currentTrack);
    if (current) playHistory.update(h => [...h, current]);
    if (contextTracks && contextTracks.length > 0 && get(queue).length === 0) {
        const idx = contextTracks.findIndex(t => t.uri === record.uri);
        const remaining = idx >= 0 ? contextTracks.slice(idx + 1, idx + 1 + QUEUE_SIZE) : [];
        if (remaining.length > 0) {
            queue.set(remaining);
        }
    }
    await _loadAndPlay(record);
}

export async function playPrevious() {
    const history = get(playHistory);
    if (history.length === 0) return;
    const prev = history[history.length - 1];
    playHistory.update(h => h.slice(0, -1));
    await _loadAndPlay(prev);
}

// Only one /sample request at a time; concurrent callers share it.
let backlogRefill = null;

// Append recommendations to the backlog. Never rejects: a failed or
// malformed response just leaves the backlog as it was.
function refillBacklog(seedUri) {
    if (backlogRefill) return backlogRefill;
    backlogRefill = (async () => {
        try {
            const samples = await sampleNext(seedUri);
            if (Array.isArray(samples)) {
                queueBacklog.update(b => [...b, ...samples]);
            } else {
                console.error('[refillBacklog] /sample returned a non-array:', samples);
            }
        } catch (err) {
            console.error('[refillBacklog] sampleNext failed:', err);
        } finally {
            backlogRefill = null;
        }
    })();
    return backlogRefill;
}

function topUpQueue() {
    const newQ = [...get(queue)];
    const newBacklog = [...get(queueBacklog)];
    while (newQ.length < QUEUE_SIZE && newBacklog.length > 0) {
        newQ.push({ ...newBacklog.shift(), in_library: true });
    }
    queue.set(newQ);
    queueBacklog.set(newBacklog);
}

export async function playNextFromQueue() {
    const seedUri = get(lastUri);
    try {
        // Block on /sample only when there is nothing else to play.
        if (get(queue).length === 0 && get(queueBacklog).length === 0) {
            await refillBacklog(seedUri);
        }
        topUpQueue();

        const q = get(queue);
        if (q.length === 0) return;
        const [next, ...rest] = q;
        queue.set(rest);

        // Otherwise refill in the background while the next track loads.
        if (get(queueBacklog).length === 0) {
            refillBacklog(seedUri).then(topUpQueue);
        }

        await playRecord(next);
    } catch (err) {
        console.error('[playNextFromQueue] failed to advance:', err);
    }
}
