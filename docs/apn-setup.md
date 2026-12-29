# APNs setup

The iOS client (Phase 8) sends its device token to `POST /notifications/device/ios`.
Notification triggers send through the dispatcher in
`src/lib/notifications/sender.ts`. APNs is the only push channel, and it stays
*disabled* until all four secrets below are set. Local dev works without them.

## Environment variables

```env
APN_KEY_ID=XXXXXXXXXX          # 10-char Key ID from https://developer.apple.com/account/resources/authkeys/list
APN_TEAM_ID=YYYYYYYYYY         # 10-char Apple Developer Team ID
APN_BUNDLE_ID=com.eato.app     # Must match the iOS app's bundle identifier
APN_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMII…\n-----END PRIVATE KEY-----\n"
```

`APN_PRIVATE_KEY` is the contents of the `.p8` file Apple hands you when
you create an APNs auth key. Newlines can be real or `\n`-escaped — the
dispatcher normalises both.

Set them in the Cloudflare dashboard, or in `.dev.vars` for local development.

## How dispatch works

1. A trigger like `sendNudgeNotification(...)` calls `sendNotification`.
2. The dispatcher queries the `push_subscription` rows of the users and sends
   to each token over HTTP/2 (`src/lib/notifications/apns.ts`).
3. Development builds get sandbox tokens. When Apple's production server answers
   `BadDeviceToken`, the push is tried on the sandbox server.
4. Tokens that Apple flags as permanently dead (`410 Gone`, or `BadDeviceToken`
   on both servers) are deleted, so the user's other devices still receive updates.

## iOS client contract

- iOS requests authorisation via `PushNotificationsManager.requestPermission()`.
- `UIApplicationDelegate.didRegisterForRemoteNotificationsWithDeviceToken`
  hands the raw token to `PushNotificationsManager.didReceive(deviceToken:)`.
- Tokens are persisted to `UserDefaults` keyed by a stable per-install
  `deviceId` (also in `UserDefaults`), so a token rotation updates the
  existing row rather than creating a duplicate.
- On sign-out we call `/notifications/device/ios/remove` so the server
  stops sending to a device the user is no longer logged in on.
