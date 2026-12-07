# Report a security issue privately

**[Email Ethan Birchenall](mailto:ethan@birchenall.dev?subject=Quick%20Fill%20security)** with the subject **Quick Fill security**. Use this route if Quick Fill shared data with the wrong site, skipped approval or exposed a credential. For sensitive evidence, start with a short description and ask to agree on a secure way to share details.

If the repository’s Security tab offers **Report a vulnerability**, you can also [open a private report on GitHub](https://github.com/ethaenall/quick-fill/security/advisories/new). You can always use the email route above as well.

## What to include

- The commit or version, OS and browser.
- Which source and approval mode were active, and which site was supposed to receive the data.
- What happened, what you expected and the permissions needed to reproduce it.
- A minimal reproduction with invented sites, messages, accounts and codes.

Keep reports out of issues, discussions and pull requests. Leave out real mail, screenshots of inboxes, codes, credentials, OAuth files, helper configuration and diagnostic dumps.

## How reports are handled

The maintainer reviews reports for the latest source on `main`, reproduces them with synthetic data and coordinates fixes and disclosure with the reporter. Agree on timing and credit privately before publishing details. Quick Fill is a developer preview.

[Privacy and permissions](PRIVACY.md) · [Verification and release status](docs/RELEASE-STATUS.md)
