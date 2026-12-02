# Security reports

Report suspected vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/kendall8388/meshforge/security/advisories/new).
Include the affected version, reproduction steps and likely impact. Do not put
real credentials, private models or sensitive job data in public issues.

MeshForge is a local, single-user application. Keep its server bound to
`127.0.0.1`; the local API can create paid jobs using the server's provider key.
Host/origin checks reduce browser cross-site access; they are not a substitute
for authentication, rate limiting or user isolation in an Internet-facing service.

Keep provider keys in `.env` or environment variables. The public repository and
release archives do not include `.env`, `data/` or private libraries. A credential
accidentally committed to a repository must be revoked/rotated; deleting its
current file does not remove copies from Git history or existing forks.

The release audit is a point-in-time source/dependency check, not a guarantee
that every vulnerability has been found. Review the notices before distributing
third-party dependencies or modified binaries.
