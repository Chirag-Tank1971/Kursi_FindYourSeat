import type { Metadata } from 'next';
import Link from 'next/link';
import { GridDemo } from '../../components/case/GridDemo';

export const metadata: Metadata = {
  title: 'How Kursi is built',
  description: 'The front-end work behind Kursi: a 3D cinema hall, live group booking, an accessible seat map, scroll-driven animation, and the tests that keep it honest.',
};

const chapters = [
  ['hall', 'A hall you can sit in'],
  ['together', 'Choosing seats together'],
  ['grid', 'A seat map without a mouse'],
  ['coverflow', 'Posters on a turntable'],
  ['speed', 'Making phones fast'],
  ['tests', 'How it is tested'],
  ['tradeoffs', 'What I chose not to do'],
  ['system', 'The design system'],
] as const;

const swatches = [
  ['House', '--house', '#1B1311', 'The room with the lights down. Every page sits on it.'],
  ['Velvet', '--velvet', '#5B1220', 'Curtains and seat fabric. Used for depth, never for text.'],
  ['Brass', '--brass', '#D2A35C', 'Rails and fittings. The one colour that asks you to act. 8:1 on House.'],
  ['Beam', '--beam', '#F4EEE2', 'Projector light. Body text and the focus ring.'],
  ['Smoke', '--smoke', '#B3A595', 'Secondary text. 7.6:1 on House, so it passes AA even when small.'],
  ['Exit', '--exit', '#4FB477', 'Exit signs. Reserved for success states.'],
] as const;

export default function HowItsBuilt() {
  return (
    <div className="case">
      <header className="topbar">
        <Link href="/" className="wordmark"><img src="/kursi-mark.svg" alt="" className="brand-mark" />kursi<span className="brand-dot" aria-hidden="true">.</span></Link>
        <Link href="/" className="button btn-outline case-back">Book a seat</Link>
      </header>

      <main id="main">
        <section className="case-hero">
          <h1>How Kursi is built</h1>
          <p className="case-lede">
            Kursi is a cinema booking site where you see the screen from your seat before you pay for it. This page walks through the
            front-end problems that took the most thought, what I tried, and what I measured. The backend (Express, Postgres, Redis) is
            real, but the interesting parts here happen in the browser.
          </p>
          <dl className="case-facts">
            <div><dt>Mobile performance</dt><dd>44 <span aria-hidden="true">→</span><span className="sr-only">to</span> 81</dd></div>
            <div><dt>Main thread blocked, ms</dt><dd>5,070 <span aria-hidden="true">→</span><span className="sr-only">to</span> 160</dd></div>
            <div><dt>Accessibility score</dt><dd>100</dd></div>
            <div><dt>Browser tests</dt><dd>27</dd></div>
          </dl>
        </section>

        <div className="case-body">
          <nav className="case-toc" aria-label="Chapters">
            <ol>{chapters.map(([id, title]) => <li key={id}><a href={`#${id}`}>{title}</a></li>)}</ol>
          </nav>

          <article className="case-article">
            <section id="hall" aria-labelledby="hall-h">
              <h2 id="hall-h">A hall you can sit in</h2>
              <p>
                The booking page shows the hall in 3D (three.js through React Three Fiber). Click a seat and the camera sits you in it, with the
                film playing on the screen and lighting the room in its own colours. The question it answers is the one people actually have:
                will I see the screen well from here?
              </p>
              <p>
                The API only knows section, row and seat number, so positions are worked out in <code>seat-layout.ts</code>, a plain TypeScript
                file with no three.js in it. It follows published cinema standards: seats 0.58 m apart, rows 1.1 m apart, and each row raised just
                enough that you see the bottom of the screen 120 mm over the eyes of the person in front. Because it is plain geometry, it is unit-tested with
                Node, and the same numbers give every seat its view rating (&ldquo;Great view&rdquo;, &ldquo;Close to the screen&rdquo;).
              </p>
              <ul className="case-points">
                <li><strong>500 seats, a handful of draw calls.</strong> Seats are instanced meshes; floors and wall panels are merged into single meshes.</li>
                <li><strong>No real-time shadows.</strong> Ambient occlusion fakes contact shadows, and only at high quality.</li>
                <li><strong>It steps down when frames drop</strong>, stops rendering when scrolled away, and shows a still frame with reduced motion.</li>
                <li><strong>It can fail safely.</strong> The hall is loaded on demand inside an error boundary; if WebGL breaks, you get the seat list instead.</li>
              </ul>
            </section>

            <section id="together" aria-labelledby="together-h">
              <h2 id="together-h">Choosing seats together</h2>
              <p>
                &ldquo;Book together&rdquo; gives you a link to send to friends. Everyone who opens it sees the same hall, each person in their own
                colour: the seats they have chosen, a name tag over them, and a ring on the seat they are looking at right now. You cannot
                take a seat a friend has already chosen.
              </p>
              <ol className="case-flow" aria-label="How one pick reaches your friends">
                <li><b>Your browser</b><span>sends what you have chosen and where you are looking. Picks go at once; &ldquo;looking&rdquo; is throttled to one update per 350 ms.</span></li>
                <li><b>Any API server</b><span>stores you in a Redis hash for this party (expires after 3 hours) and publishes the whole party.</span></li>
                <li><b>Redis pub/sub</b><span>has one channel per party, so it does not matter which server each friend is connected to.</span></li>
                <li><b>Every API server</b><span>shares one subscriber and passes the message to its open streams.</span></li>
                <li><b>Your friend&rsquo;s browser</b><span>gets the snapshot over Server-Sent Events and redraws the tags and seats.</span></li>
              </ol>
              <p>
                Each message is the <em>whole</em> party, not a change. That costs a few hundred bytes more, but a dropped or late message is fixed by
                the next one, so there are no ordering bugs to chase. SSE suits this better than WebSockets here: updates only flow one way, the
                browser reconnects on its own, and writes go through ordinary POST requests that already have login and rate limits.
              </p>
              <p>
                Leaving is the hard part of presence. Closing the tab sends a <code>keepalive</code> request, and anyone silent for 35 seconds is
                dropped, which covers phones that sleep without saying goodbye.
              </p>
            </section>

            <section id="grid" aria-labelledby="grid-h">
              <h2 id="grid-h">A seat map without a mouse</h2>
              <p>
                A 3D canvas means nothing to a screen reader, so the seat list is a proper ARIA grid rather than a wall of buttons. The whole map is
                one Tab stop, and arrow keys move around inside it. Each seat reads out its row, price, state and the same view rating the 3D hall
                shows, so you get the same information without seeing it. Try it below: Tab into the map and use the arrow keys.
              </p>
              <GridDemo />
              <table className="case-keys">
                <caption>Keys in the seat map</caption>
                <thead><tr><th scope="col">Key</th><th scope="col">What it does</th></tr></thead>
                <tbody>
                  <tr><td><kbd>←</kbd> <kbd>→</kbd></td><td>Next seat in the row. Stops at the end rather than wrapping.</td></tr>
                  <tr><td><kbd>↑</kbd> <kbd>↓</kbd></td><td>Same position in the row in front or behind, across section breaks.</td></tr>
                  <tr><td><kbd>Home</kbd> <kbd>End</kbd></td><td>Start or end of the row. With <kbd>Ctrl</kbd>, the first or last seat in the hall.</td></tr>
                  <tr><td><kbd>Page Up</kbd> <kbd>Page Down</kbd></td><td>Jump a whole section.</td></tr>
                  <tr><td><kbd>Space</kbd> <kbd>Enter</kbd></td><td>Choose the seat, or let it go.</td></tr>
                </tbody>
              </table>
              <p>
                A polite live region reports what changed: &ldquo;B3 chosen, 1 of 6&rdquo;, or that someone just bought a seat you were looking at.
                The movement rules live in <code>seat-grid-nav.ts</code>, a pure function with its own unit tests, and a browser test walks the real
                page with the keyboard. Every seat&rsquo;s accessible name includes the number printed on it, so voice-control users can
                say what they see.
              </p>
            </section>

            <section id="coverflow" aria-labelledby="coverflow-h">
              <h2 id="coverflow-h">Posters on a turntable</h2>
              <p>
                The home page shows films as a row of posters that turn as you scroll, with a stage lamp that swings onto the film in the middle.
                The turning uses no JavaScript. Each poster gets a scroll timeline for its position in the row, and one keyframe animation poses it
                from &ldquo;just arrived on the right&rdquo; to &ldquo;leaving on the left&rdquo;.
              </p>
              <pre className="case-code"><code>{`.cover {
  view-timeline: --cover inline;
  animation: cover-depth linear both;
  animation-timeline: view(inline);
}

@keyframes cover-turn {
  0%   { transform: translateX(-62%) translateZ(-260px) rotateY(-56deg) }
  50%  { transform: translateX(0)    translateZ(40px)   rotateY(0) }
  100% { transform: translateX(62%)  translateZ(-260px) rotateY(56deg) }
}`}</code></pre>
              <p>
                Because the browser drives the animation from the scroll position, it stays smooth while the main thread is busy. JavaScript only
                does what CSS cannot: the arrow buttons, the &ldquo;3 of 12&rdquo; count, dragging with a mouse, and restarting the lamp&rsquo;s swing
                in the direction you moved. Browsers without scroll timelines get a normal scrolling row. Tabbing to a poster centres it, so the
                focused film is never hidden behind its neighbours.
              </p>
            </section>

            <section id="speed" aria-labelledby="speed-h">
              <h2 id="speed-h">Making phones fast</h2>
              <p>
                The first mobile Lighthouse run scored 44. The trace showed one cause: the opening theatre curtains, a three.js cloth scene,
                blocked the main thread for five seconds on a mid-range phone. A desktop GPU hid it.
              </p>
              <p>
                The fix was not to optimise the curtains but to skip them where they cost too much. After hydration, the page checks for a touch
                screen, a narrow viewport, four or fewer CPU cores, or Data Saver. Those devices get a CSS curtain that opens the same way. Checking
                after hydration keeps server and client HTML the same.
              </p>
              <table className="case-scores">
                <caption>Lighthouse 12 on the production build</caption>
                <thead><tr><th scope="col">Measure</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
                <tbody>
                  <tr><th scope="row">Mobile performance</th><td>44</td><td>81</td></tr>
                  <tr><th scope="row">Mobile total blocking time</th><td>5,070 ms</td><td>160 ms</td></tr>
                  <tr><th scope="row">Desktop performance</th><td>84</td><td>93</td></tr>
                  <tr><th scope="row">Desktop total blocking time</th><td>240 ms</td><td>70 ms</td></tr>
                  <tr><th scope="row">Accessibility, best practices, SEO</th><td colSpan={2}>100 each</td></tr>
                </tbody>
              </table>
              <p>
                The budget now runs in CI with Lighthouse CI: a pull request fails if desktop performance drops below 85, accessibility below 95,
                blocking time goes over 300 ms, or layout shift over 0.1.
              </p>
            </section>

            <section id="tests" aria-labelledby="tests-h">
              <h2 id="tests-h">How it is tested</h2>
              <p>Every push runs the same checks in GitHub Actions. Each layer catches a different kind of mistake:</p>
              <dl className="case-layers">
                <div><dt>Unit tests</dt><dd>Seat geometry, view ratings and keyboard movement, as pure functions run with Node&rsquo;s own test runner.</dd></div>
                <div><dt>Browser tests</dt><dd>27 Playwright tests on the production build: picking from the 3D hall, keyboard-only booking, a two-person party, invite links. The API is mocked so they are fast and repeatable.</dd></div>
                <div><dt>Screenshots</dt><dd>The 3D hall is compared pixel by pixel, on desktop and phone, so a lighting or camera change cannot slip through unseen.</dd></div>
                <div><dt>Accessibility</dt><dd>axe-core runs on the home page, the seat map and sign-in, and fails the build on any serious or critical issue.</dd></div>
                <div><dt>Performance</dt><dd>Lighthouse CI with the budget above.</dd></div>
                <div><dt>Backend</dt><dd>Integration tests against real Postgres and Redis, including that a seat is never sold twice under heavy concurrency, and that party snapshots reach a second server.</dd></div>
              </dl>
            </section>

            <section id="tradeoffs" aria-labelledby="tradeoffs-h">
              <h2 id="tradeoffs-h">What I chose not to do</h2>
              <ul className="case-points">
                <li><strong>No Storybook.</strong> The design system is the last section of this page, rendered from the same CSS the site uses. A second build to keep in step with Next.js cost more than it gave a project this size.</li>
                <li><strong>No WebSockets.</strong> Live seats and parties only push one way. SSE kept the server as plain HTTP.</li>
                <li><strong>No diffs over the wire.</strong> Whole snapshots are slightly bigger and much harder to get wrong.</li>
                <li><strong>No 3D curtains on phones.</strong> The effect was not worth five seconds of a frozen page.</li>
                <li><strong>No animation library for the poster row.</strong> CSS scroll timelines run off the main thread; a JavaScript version would compete with the 3D hall for it.</li>
              </ul>
            </section>

            <section id="system" aria-labelledby="system-h">
              <h2 id="system-h">The design system</h2>
              <p>
                The direction is &ldquo;lights down&rdquo;: the moment the house lights dim and only the projector and the brass fittings are left.
                Everything below uses the site&rsquo;s own stylesheet, so if it changes there, it changes here.
              </p>

              <h3>Colour</h3>
              <ul className="case-swatches">
                {swatches.map(([name, token, hex, use]) => (
                  <li key={token}>
                    <span className="case-chip" style={{ background: `var(${token})` }} aria-hidden="true" />
                    <b>{name}</b> <code>{token}</code> <span className="case-hex">{hex}</span>
                    <p>{use}</p>
                  </li>
                ))}
              </ul>

              <h3>Type</h3>
              <div className="case-type">
                <div><p className="case-type-display">Big Shoulders</p><p>Headings. Tall and narrow, like the letters on a cinema marquee. Weights 600 and 800.</p></div>
                <div><p className="case-type-text">Schibsted Grotesk</p><p>Everything else. Sturdy at small sizes on a dark background. Weights 400 to 700.</p></div>
              </div>

              <h3>Buttons</h3>
              <div className="case-row">
                <button type="button" className="button btn-brass">Book your seat</button>
                <button type="button" className="button btn-outline">See the hall</button>
                <button type="button" className="button btn-brass" disabled>Hold expired</button>
              </div>

              <h3>Seats</h3>
              <div className="case-row case-seats" aria-hidden="true">
                <span><i className="seat" /> Available</span>
                <span><i className="seat selected" /> Chosen</span>
                <span><i className="seat unavailable" /> Taken</span>
                <span><i className="seat party-pick" style={{ ['--party' as string]: '#5fb3d9' }} /> A friend&rsquo;s</span>
              </div>
              <p className="case-note">State is never colour alone: taken seats are also dimmed and disabled, and each seat says its state out loud.</p>

              <h3>Motion</h3>
              <p>
                Things move the way they would in a cinema: curtains open, a lamp swings and settles, the room dims. Nothing bounces, and
                with <code>prefers-reduced-motion</code> set, the curtains are skipped, the posters sit in a plain row and the 3D hall shows a still.
              </p>
            </section>
          </article>
        </div>
      </main>

      <footer className="site-footer">
        <span className="footer-logo"><img src="/kursi-mark.svg" alt="" className="brand-mark" />kursi<span className="brand-dot" aria-hidden="true">.</span></span>
        <p>Kursi is a demo booking system. Payments are simulated and no money is taken.</p>
      </footer>
    </div>
  );
}
