"use strict";

// Final deletion of archived tenants is disabled until a deletion policy is
// approved. The script refuses to run and the helper refuses to purge.

const PURGE_DISABLED_MESSAGE =
  "tenant purge is disabled until a deletion policy is approved";

async function purgeArchivedTenants() {
  throw new Error(PURGE_DISABLED_MESSAGE);
}

if (require.main === module) {
  console.error(PURGE_DISABLED_MESSAGE);
  process.exit(1);
}

module.exports = { purgeArchivedTenants, PURGE_DISABLED_MESSAGE };
