import { withTimeout } from "../src/modules/broadcaster/withTimeout.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  let timedOut = false;
  try {
    await withTimeout(sleep(200).then(() => 1), 50, "slow");
  } catch (e) {
    timedOut = true;
    const msg = e instanceof Error ? e.message : String(e);
    assert(msg.includes("timeout"), `timeout error message: ${msg}`);
    assert(msg.includes("slow"), `label in error: ${msg}`);
  }
  assert(timedOut, "slow promise must reject on timeout");

  const n = await withTimeout(Promise.resolve(42), 500, "fast");
  assert(n === 42, `fast promise must return value, got ${n}`);

  console.log("invite-stats-timeout-selftest: OK");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
