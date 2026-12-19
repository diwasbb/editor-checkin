# Editor check-in

Unchained's check-in board for video editors.

- **Editor page** (`/`): editors create an account (Google or email and password), wait for approval, then get their own dashboard: check in, list jobs with ETAs, check out, mark days off. Teammates only see who's working and the on-time leaderboard.
- **Admin page** (`/admin/`): only the admin account can open it. Every editor's pipeline, past days, the leaderboard, hours, days off, and approving or removing editors.

Static files on GitHub Pages. Sign-in and data are on Firebase (free Spark plan). Who can read what is enforced by Firestore security rules, which are kept out of this repo because they name the admin account.

## Setup

1. Create a Firebase project, add a **Web app**, and paste its config into `config.js`.
2. **Authentication** → Sign-in method: turn on **Google** and **Email/Password**. Under Settings → Authorized domains, add the GitHub Pages domain.
3. **Firestore Database** → create it, then paste the access rules under Rules and publish.

## Updating

When `app.js` or `style.css` changes, bump the `?v=` number on both in `index.html` and `admin/index.html`, so browsers never run cached code against a newer page.

## Install as an app

Both pages can be installed so they open in their own window, without the browser bar:

- **iPhone or iPad:** open the link in Safari, tap Share, then Add to Home Screen.
- **Mac:** in Safari, File → Add to Dock. In Chrome, Edge or Brave, use the install icon in the address bar.
- **Windows:** in Chrome or Edge, use the install icon in the address bar.

The **Install app** link in the header shows these steps for the device in use. The installed app loads fresh from the site each time, shows an offline screen with no connection, and offers a Reload button when a newer version goes live.
