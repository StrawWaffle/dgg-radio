import { sitePath } from '../client/paths';
import './GlorpPage.css';

const GLORP = 'https://strawwaffle.dev/glorp/';

interface ShotProps {
  file: string;
  width: number;
  height: number;
  alt: string;
  caption: string;
  eager?: boolean;
}

/** A picture of the card, taken at twice its size and shown at half. */
function Shot({ file, width, height, alt, caption, eager = false }: ShotProps) {
  return (
    <figure className="glorp-shot">
      <img
        src={sitePath(`/images/glorp/${file}`)}
        width={width / 2}
        height={height / 2}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
      />
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

/** What the Glorp userscript adds for DGG Radio in destiny.gg chat, and how to get it. */
export default function GlorpPage() {
  return (
    <main className="glorp-main">
      <h1>DGG Radio in destiny.gg chat</h1>
      <p className="glorp-lede">
        Glorp is a community userscript for destiny.gg chat, not made by destiny.gg. It can put a small DGG Radio
        card in chat: what's playing, the votes, saving to your playlists and your queue, without leaving the chat.
        The music still plays in a DGG Radio tab, which the card controls.
      </p>

      <section className="glorp-section">
        <div className="glorp-text">
          <h2>Getting it</h2>
          <ol>
            <li>
              Install a userscript manager: <a href="https://www.tampermonkey.net/">Tampermonkey</a> or{' '}
              <a href="https://violentmonkey.github.io/">Violentmonkey</a>.
            </li>
            <li>
              Install Glorp from <a href={`${GLORP}#userscript`}>its page</a>.
            </li>
            <li>
              On destiny.gg, open Glorp's settings, and under <strong>DGG Radio</strong> turn on{' '}
              <strong>Show the DGG Radio card</strong>.
            </li>
            <li>
              Sign in here on DGG Radio, in the same browser. The card uses that sign-in to vote, save and queue;
              signed out, it still shows what's playing.
            </li>
          </ol>
        </div>
      </section>

      <section className="glorp-section">
        <div className="glorp-text">
          <h2>The card</h2>
          <p>
            The display scrolls the track on air, with who requested it, how far in it is and how many are listening.
            Press <strong>Open</strong> to start DGG Radio in its own tab; once the card is linked to it (the green{' '}
            <strong>LINK</strong> light), it plays, pauses, mutes and sets the volume there.
          </p>
          <p>
            Drag the card anywhere by its display. The minus button hides it, and the radio tower under chat's
            message box, with how many are listening, brings it back. The station picker beside <strong>QUEUE</strong> switches stations.
          </p>
          <p>
            A tower after a name in chat means that person is listening to the same station. Glorp can also post a
            line in chat when a track starts, when one is skipped and when your own request comes on; each can be
            turned off in its settings.
          </p>
        </div>
        <Shot
          file="card-in-chat.webp"
          width={1240}
          height={810}
          eager
          alt="destiny.gg chat with the DGG Radio card above the message box: Teardrop by Massive Attack on the display, requested by Pinecone42, 12 listening, linked, with pause, mute, volume, 7 upvotes, 1 downvote, the heart, the station picker and QUEUE. Radio towers after some names in chat."
          caption="The card linked to its DGG Radio tab. Towers after names mark who's listening."
        />
      </section>

      <section className="glorp-section">
        <div className="glorp-text">
          <h2>Votes and playlists</h2>
          <p>
            Vote on the track as you would here. The heart saves it to <strong>Liked</strong>; the arrow beside it
            opens your playlists, to save it to any of them or start a new one.
          </p>
        </div>
        <Shot
          file="playlist.webp"
          width={1240}
          height={1060}
          alt="The Save to playlist menu above the card, for Teardrop: Liked is ticked, Late night and Stream intro picks are not, and a field to create a new playlist."
          caption="Saving the track on air to a playlist."
        />
      </section>

      <section className="glorp-section">
        <div className="glorp-text">
          <h2>The Queue</h2>
          <p>
            <strong>QUEUE</strong> opens your queue over the page. Paste a YouTube or SoundCloud link to add it, or
            type words to search. Below that are your tracks, which you can take back, and whether you're in the
            rotation, with a button to join or leave it. <strong>Up next</strong> shows everyone's tracks in the order
            they'll play.
          </p>
          <p>
            Reordering your queue, adding from your playlists and the rest of DGG Radio stay here on the site;{' '}
            <strong>Open DGG Radio</strong> at the foot of the Queue comes back to it.
          </p>
        </div>
        <Shot
          file="queue.webp"
          width={1240}
          height={1260}
          alt="The Queue over chat: a field for a link or words to search, Your queue with two tracks and Leave queue, and Up next with three tracks and who requested them."
          caption="The Queue: add, see your tracks, join or leave the rotation."
        />
      </section>

      <p className="glorp-more">
        More about Glorp, including its Android app for destiny.gg chat: <a href={GLORP}>strawwaffle.dev/glorp</a>.
      </p>
    </main>
  );
}
