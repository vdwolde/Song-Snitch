// Loads the Spotify Web Playback SDK once and wraps it as a device the host tab
// exposes. `initialised` is a module-level guard because React StrictMode
// double-invokes effects in dev — without it, two devices would fight for playback.
let initialised = false;
let sdkPlayer: Spotify.Player | null = null;

function loadSdk(): Promise<void> {
  return new Promise((resolve) => {
    if (window.Spotify) {
      resolve();
      return;
    }
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const script = document.createElement('script');
    script.src = 'https://sdk.scdn.co/spotify-player.js';
    document.body.appendChild(script);
  });
}

interface PlayerHandlers {
  onReady: (deviceId: string) => void;
  onTrackEnded: () => void;
  onError: (message: string, reconnect?: boolean) => void; // reconnect: only a new Spotify login repairs it
  onPlaybackFailed: (failed: boolean) => void; // no sound, although the server's play command was taken
}

/** Call from a click or key: a browser that blocked autoplay lets this tab play after it. */
export async function activatePlayer(): Promise<void> {
  await sdkPlayer?.activateElement();
}

/** Where the song is now, for the progress bar. Null while nothing plays. */
export async function songPosition(): Promise<{ position: number; duration: number } | null> {
  const state = await sdkPlayer?.getCurrentState();
  return state && !state.paused ? { position: state.position, duration: state.duration } : null;
}

export async function initPlayer(handlers: PlayerHandlers): Promise<void> {
  if (initialised) return;
  initialised = true;
  await loadSdk();

  const player = new window.Spotify.Player({
    name: 'Song Snitch',
    getOAuthToken: (cb) => {
      fetch('/api/host/token')
        .then((r) => r.json())
        .then((d: { accessToken?: string; error?: string }) => {
          if (d.accessToken) cb(d.accessToken);
          else handlers.onError('The Spotify login has ended. Reconnect to play the next song; the game stays as it is.', true);
        })
        .catch(() => handlers.onError('The game server does not answer. Check that its window is still open.'));
    },
    volume: 1,
  });
  sdkPlayer = player;

  player.addListener('ready', ({ device_id }) => handlers.onReady(device_id));
  player.addListener('authentication_error', () =>
    handlers.onError('The Spotify login has ended. Reconnect to play the next song; the game stays as it is.', true),
  );
  player.addListener('account_error', () => handlers.onError('Spotify Premium is required to host.'));
  player.addListener('initialization_error', () =>
    handlers.onError("This browser can't play Spotify audio — try desktop Chrome or Edge."),
  );
  // The server disambiguates a genuine end from the SDK's spurious post-play(0,true)
  // event (see server/game.ts's trackEnded) — the client just reports every one.
  player.addListener('player_state_changed', (state) => {
    if (state && state.paused && state.position === 0) handlers.onTrackEnded();
    if (state && !state.paused) handlers.onPlaybackFailed(false);
  });
  player.addListener('playback_error', () => handlers.onPlaybackFailed(true));
  player.addListener('autoplay_failed', () => handlers.onPlaybackFailed(true));

  await player.connect();
}
