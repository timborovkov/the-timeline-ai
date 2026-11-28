if (!process.stdout.isTTY || !process.stdin.isTTY) {
  console.error('Open a private interactive terminal in the running web container.');
  process.exit(1);
}
const controller = new AbortController();
for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(event, () => controller.abort());
try {
  const { waitForNotionVerification } = await import('@timeline/shared/integrations');
  const result = await waitForNotionVerification(() => {
    console.log('Ready. Create the subscription or click Resend token in Notion now.');
  }, controller.signal);
  if (result.status === 'busy') {
    console.error(
      'Another terminal is already waiting. Use that terminal or cancel it before retrying.',
    );
    process.exit(1);
  }
  if (result.status === 'timeout') {
    console.error(
      'No verification received in ten minutes. Run the command again, then resend in Notion.',
    );
    process.exit(1);
  }
  console.log('Paste this token into Notion and click Verify subscription:');
  console.log(result.token);
  console.log(
    'Once Notion accepts it, set NOTION_WEBHOOK_VERIFICATION_TOKEN on the web service to the same value.',
  );
  process.exit(0);
} catch {
  console.error(
    controller.signal.aborted
      ? 'Verification cancelled.'
      : 'Could not receive the token. Check Redis and the integration encryption key on the web service.',
  );
  process.exit(1);
}
