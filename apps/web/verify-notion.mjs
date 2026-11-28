if (!process.stdout.isTTY || !process.stdin.isTTY) {
  console.error('Open a private interactive terminal in the running web container.');
  process.exit(1);
}
try {
  const { waitForNotionVerification } = await import('@timeline/shared/integrations');
  const token = await waitForNotionVerification(() => {
    console.log('Ready. Create the subscription or click Resend token in Notion now.');
  });
  console.log('Paste this token into Notion and click Verify subscription:');
  console.log(token);
  console.log(
    'Once Notion accepts it, set NOTION_WEBHOOK_VERIFICATION_TOKEN on the web service to the same value.',
  );
  process.exit(0);
} catch (error) {
  console.error(
    error instanceof Error && error.message.startsWith('No verification received')
      ? error.message
      : 'Could not receive the token. Check Redis and the integration encryption key on the web service.',
  );
  process.exit(1);
}
