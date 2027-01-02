# iPhone, iPad and Mac

You can use Agent House from any browser. These apps add things a browser can't do.

| | Get it | Needs |
|---|---|---|
| **iPhone and iPad** | [App Store](https://apps.apple.com/app/agenthouse/id6834570872) | iOS or iPadOS 26+ |
| **Mac** | [Download](https://github.com/ealush/agent-house/releases/latest/download/Agent-House.dmg) ([how to install it](install.md#the-mac-app)) | macOS 26+ |
| **Home Screen web app** | Open your host's address, **Share → Add to Home Screen** | any phone or tablet |

To connect one to your host, see [Add your other devices](install.md#4-add-your-other-devices).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="images/phones-light.webp">
    <img src="images/phones-dark.webp" width="860" alt="Agent House in a phone's browser: the Inbox with a question to answer, a chat with an agent, and the diff of a pull request">
  </picture>
</p>
<p align="center"><sub>The web app on a phone. The iPhone app has the same screens, in a native design.</sub></p>

## What the native app adds

- A device key in the Secure Enclave, behind Face ID or Touch ID.
- Voice that can be transcribed on the device.
- Notes you can write offline.
- On iPad and Mac: panes, workspaces and keyboard shortcuts.
- On a Mac: it can run the host itself.

## Notifications

| Client | While it's open | While it's closed |
|---|---|---|
| Home Screen web app | yes | yes |
| Browser on a computer | yes | yes, while the browser runs |
| App Store app | yes | no |
| App you build and sign yourself | yes | yes, with your own Apple key |

The App Store app can't alert you while it's closed because Apple accepts notifications only with the app
developer's key, which your host doesn't have. [A relay](../apps/relay/README.md) that passes your host's
alerts on, sealed, is built but not in use yet. Until it is, add the web app to your Home Screen for alerts.
You can use both.

### Use your own Apple key

If you sign the app with your own paid Apple Developer account, make an APNs key there, put it on the host
and add this to `~/.config/ah/config.json`:

```json
{
  "apns": {
    "teamId": "ABCDE12345",
    "keyId": "KEY1234567",
    "keyFile": "~/.config/ah/AuthKey_KEY1234567.p8",
    "topic": "<the app's bundle ID>"
  }
}
```

Then make the key readable only by you: `chmod 600 ~/.config/ah/AuthKey_KEY1234567.p8`.

## Build it

The app's source is in [`apps/ios`](../apps/ios). Its [README](../apps/ios/README.md) explains how to build
and test it.
