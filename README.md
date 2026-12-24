# AI API Key Tester

Paste an API key to check whether it works, see which models it unlocks, and send a test message.

![A verified Groq key with its models listed (sample data)](docs/screenshot.png)

*Screenshot uses sample data.*

## Features

- **300+ providers:** model labs, inference clouds, gateways, and voice, image and video services. Search by name, or scroll the list.
- **Specific errors:** tells an invalid key apart from one that is rate limited, out of credits or missing permissions.
- **Model browser:** search the models a key can use, with context limits taken from the provider's own data.
- **Live test:** send a message to any chat model the key unlocks. This uses a small amount of the key's credit.

## How keys are handled

The browser sends the key to this app's server, which forwards it to the selected provider. It is not stored or logged. Malformed keys are rejected before any request is made, and changing the provider or key clears the previous result so a key can't be sent to the wrong provider.

Some providers publish their model list without authentication, so listing models doesn't prove a key is valid. For those the app checks the key against an endpoint that requires it. Inception and SubQ only check a key on a complete request, so testing one sends a one-token message.

Providers that need more than a key, such as an account ID, project or resource name (Azure, Vertex AI, Databricks, Snowflake, watsonx), are not included. Amazon Bedrock keys are checked in us-east-1. The provider list is based on [models.dev](https://models.dev).

## Run it locally

Requires Node.js 22.18 or later.

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

```bash
npm test      # provider logic, with mocked responses
npm run lint
npm run build
```

## Structure

- `src/lib/catalog.ts`: the provider list and search
- `src/lib/providers.ts`: key verification and chat
- `src/app/api/`: thin route handlers around it
- `src/app/page.tsx`: the interface

Built with Next.js, React and TypeScript.

## License

[Apache 2.0](LICENSE)
