// What the host screen shows when something outside the game stops it: no Spotify client ID yet, or no phone
// that can reach the laptop.
import { TriangleAlert } from 'lucide-react';
import { PLAYER_REDIRECT_URI } from './spotify-top-tracks';
import { CopyButton } from './ui';

function CopyValue({ value }: { value: string }) {
  return (
    <span className="copy-value">
      <code>{value}</code>
      <CopyButton text={value} label="Copy" done="Copied" ariaLabel={`Copy ${value}`} />
    </span>
  );
}

/** Instead of a Connect button that would send an empty client ID to Spotify. Shows no secret: PKCE has none. */
export function SetupCard({ redirectUri }: { redirectUri: string }) {
  return (
    <div className="help-card">
      <h2>Set up Spotify</h2>
      <ol>
        <li>
          Create an app on the{' '}
          <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener noreferrer">
            Spotify developer dashboard
          </a>
          .
        </li>
        <li>
          Give that app these two redirect addresses. The second one is only for the “top tracks” mode.
          <CopyValue value={redirectUri} />
          <CopyValue value={PLAYER_REDIRECT_URI} />
        </li>
        <li>
          Put the app’s client ID in the file <code>.env</code> in the Song Snitch folder, then close the Song Snitch window and start it again.
          <CopyValue value="SPOTIFY_CLIENT_ID=" />
        </li>
      </ol>
    </div>
  );
}

/** The lobby shows this after a minute in which no other device reached the server. */
export function NetworkHelp() {
  return (
    <div className="help-card" role="status">
      <h2>
        <TriangleAlert className="icon" aria-hidden="true" /> No phone has reached this computer yet
      </h2>
      <ul>
        <li>The phone is on mobile data or on another WiFi than this computer.</li>
        <li>Windows Firewall blocks the game: allow Node.js on private networks.</li>
        <li>A guest network keeps devices apart: use the main WiFi.</li>
        <li>The QR code has the wrong address, for example because of a VPN: compare it with this computer’s WiFi address.</li>
      </ul>
    </div>
  );
}
