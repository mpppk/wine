// Sentry の個人情報収集をブラウザと Workers の両方で明示的に無効化する。
export const sentryDataCollection = {
	userInfo: false,
	cookies: false,
	httpHeaders: { request: false, response: false },
	httpBodies: [],
	urlQueryParams: false,
	genAI: { inputs: false, outputs: false },
	graphQL: { document: false, variables: false },
	databaseQueryData: false,
	stackFrameVariables: false,
};
