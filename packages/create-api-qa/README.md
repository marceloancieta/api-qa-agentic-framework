# create-api-qa

Creates a project from a release of the API QA agentic framework: contract-driven test design,
Playwright and TypeScript execution, test-management and tracker adapters, and the agentic process
that connects them.

```sh
npm create api-qa my-api-tests
```

Needs Node 22.18 or later on the 22 line, 24.11 or later on the 24 line, or 26 or later, and git; Docker runs the example APIs.

## What it does

The package carries one framework release, the one its version names. In the new directory it:

1. unpacks that release;
2. starts the project's own backlog with `REPO-01`, naming the release and its commit, and keeps
   only the header of the changelog;
3. names the package after the directory (or `--name`), at version `0.0.0`, in `package.json` and
   `package-lock.json`, with a description to replace and git's `user.name` as author;
4. makes the first commit on `main`, when git has a `user.email`;
5. runs `npm ci`.

It refuses a directory that exists and is not empty. The package's own options go after `--`,
because npm keeps the options before it for itself:

```text
npm create api-qa <directory> -- [--name <package-name>] [--skip-git] [--skip-install]
```

## Then

`npm run gates` passes before you change anything. Of the adoption steps in the framework's guide
`docs/guides/adopt-the-template.md`, these remain:

- add your copyright line to `NOTICE` for what you add (step 3), and move `REPO-01` to **Done**
  with the hash of the first commit;
- point the community files at your project: `SECURITY.md`, the contact in `CODE_OF_CONDUCT.md`,
  the badges of `README.md` and the links in `.github/ISSUE_TEMPLATE/config.yml` still speak for
  the framework (step 3);
- create the GitHub repository from the new clone and set it up (step 2);
- add your first API as a service pack with `npm run scaffold:service`
  (`docs/guides/add-a-service-pack.md`).

## License

Apache-2.0. The framework's `LICENSE` and `NOTICE` travel with the package and with every project
it creates.
