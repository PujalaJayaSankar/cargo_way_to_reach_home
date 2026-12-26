# Cargo mobile app (Android APK)

`mobile/cargo.apk` is the installable Android app. It is a WebView wrapper that opens the Cargo web apps (customer, driver, admin) from your Cargo server. It uses the same API and database as the browser version.

## Install on a phone

1. Copy `mobile/cargo.apk` to the phone (USB, Bluetooth, or any file share).
2. Open the file on the phone. If Android asks, allow **Install unknown apps** for the app you use to open it (Files, Chrome, etc.).
3. Tap **Install**, then **Open**. The app is named **Cargo**.

On first launch the app shows a **Server address** screen. Tap **Connect** to use the saved default address, or type another address.

## Server address

The default address inside the APK is a Cloudflare quick tunnel to your computer:

```
https://avon-unlimited-caring-poem.trycloudflare.com
```

It works on mobile data and on any Wi-Fi **only while your computer runs the API server and the tunnel**. A quick tunnel is for demos. The address changes when you start a new tunnel.

To use the phone on the same Wi-Fi as your computer, type instead:

```
http://10.50.64.52:3000
```

(The computer IP can change. Check it with `ipconfig` on Windows.) If Windows asks about the firewall for Node.js, allow it on private networks.

To open the server address screen again later, stop the app or wait for the "Cannot reach the server" screen, then tap **Change server address**.

The login code shows on the screen because the server runs in local mode (no SMS provider). It is not secure for public use.

## Start the server and a public tunnel

Run these from the repo root:

```bash
npm start                                                 # API + web apps on http://localhost:3000
./mobile/.tools/cloudflared.exe tunnel --url http://localhost:3000 --no-autoupdate
```

The tunnel prints a new `https://<random>.trycloudflare.com` address. Type that address in the app, or make a new APK with it as the default (next section).

## Build the APK

The APK is built without Gradle:

```bash
bash mobile/build-apk.sh                                          # keep the current default server address
bash mobile/build-apk.sh https://new-tunnel.trycloudflare.com     # set a new default server address
```

The script compiles the Java source, makes the icon, links resources, builds the DEX, zipaligns, signs and verifies. Result: `mobile/cargo.apk` (about 21 KB).

Files:

| Path | What it is |
|------|------------|
| `mobile/app/AndroidManifest.xml` | App name `Cargo`, package `com.cargo.app`, network and location permissions, cleartext allowed for local Wi-Fi addresses |
| `mobile/app/java/com/cargo/app/MainActivity.java` | WebView screen, server address screen, retry screen, location permission, back button |
| `mobile/app/res/mipmap-xxxhdpi/ic_launcher.png` | Launcher icon (made by `mobile/.tools/make-icon.js`) |
| `mobile/cargo.keystore` | Signing key. Password `cargo123`, alias `cargo`. Keep it to install updates over the old app |
| `mobile/.android-sdk/` | Android SDK (command line tools, platform 35, build-tools 35, platform-tools); ignored by git |
| `mobile/.tools/` | `cloudflared.exe`, helper scripts and logs; ignored by git |
| `mobile/build/` | Build work files and logs; ignored by git |

The app targets Android 7.0 (API 24) and newer. It uses the phone's system WebView.

## What the app does not do

- It is not on Google Play. You install the APK file directly. Android shows a warning because the app is signed with a local demo key.
- It needs internet for the server, map tiles and address search.
- It does not bundle the web files. The server must run.
