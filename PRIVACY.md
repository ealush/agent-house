# Privacy Policy — Agent House (ah)

Last updated: 29 December 2026

Agent House ("ah") lets you run and steer coding agents and terminals on your own computers. It is made by Evyatar Alush. Contact: code@ealush.com.

## In short

- The developer receives nothing from Agent House, unless you turn on alerts through the developer's relay. It can't read them and keeps nothing.
- Your sessions, code and files stay on your own computers and devices.
- Your agents, and the optional features you turn on, talk to services you choose.

## What the app is

Agent House is a server that runs on your own computer, and apps that connect to it. There is no account with the developer. The developer runs one server, a relay for alerts, which nothing uses until you turn it on.

The server listens only on the computer it runs on. Your other devices reach it over your own Tailscale network, which Agent House can set up for you. It is never published to the public internet.

To connect the app, you enter your server's address and a one-time setup code from it. The app then makes a key in your device's Secure Enclave, used only to sign in to your server. In a browser, you create a passkey instead.

## What the developer receives

Nothing, unless you turn on the relay below: no personal data, analytics, location, contacts, device identifiers or crash reports. There are no ads and no trackers.

**Alerts while the App Store app is closed** can only be sent with the developer's Apple key. For them the developer runs a relay on Cloudflare, which passes an alert from your computer to Apple. It isn't in use yet. It's used only if the owner of the computer sets it there, and you then turn on "Alerts while the app is closed" on your device.

- **What it sees, while it passes an alert on:** your device's address at Apple (its push token), your computer's internet address, a random key that stands for your sign-in and is the same each time, the time, and whether it's an alert or a silent update.
- **What it can't see:** what the alert says, and the names of your computer and sessions. Your computer seals those for your device. Apple can't read them either.
- **What it keeps:** nothing. Cloudflare counts requests for about a minute, by keyed hashes of the two addresses, to stop abuse, and handles the traffic under its own policy.

Turn the switch off, or sign out, and your computer deletes what it had for your device.

## Where your data goes

Your sessions, code, terminal output, files and saved keys are stored on your own computers. They travel between your devices over your own Tailscale network. Devices you sign in on can keep an encrypted copy of recent conversations.

Some features send data to services that you choose or already use:

- **Your coding agents** (Claude Code, Codex and others) talk to their own providers, under your accounts. When some agents update, Agent House runs a short test with them, which sends test prompts and uses a little of your quota. You can turn this off with `"conformance": { "onUpdate": false }`.
- **Side chat and the AI reviewer** send your question, and the code or conversation it is about, to the AI provider you add.
- **Voice** sends your recordings, or the text to read aloud, to the speech provider you choose. Without one, the app transcribes on the device, and a browser uses its own speech recognition, which may send audio to the browser's maker.
- **Notifications** are off until you turn them on. They go through your browser maker's push service, or through Apple if you set up your own key or use [the developer's relay](#what-the-developer-receives). They can include a session's title and what it is asking; through the relay, only your device can read those.
- **GitHub.** Agent House reads pull requests and posts your reviews with your own GitHub sign-in, and gets its own updates from GitHub.
- **Pictures from the web** in a message are not loaded until you ask for them. They then come from the site that hosts them.

Each service handles your data under its own privacy policy.

## Children's privacy

Agent House is not directed at children under 13, and it collects no data from anyone, including children.

## Changes to this policy

If this policy changes, the updated version will be posted here, with a new "Last updated" date. Continued use of the app after a change means you accept the updated policy.

## Contact

Questions about this policy: Evyatar Alush, code@ealush.com.
