const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { BSON, MongoClient, ObjectId } = require("mongodb");
const tar = require("tar");

async function verify() {
  const client = new MongoClient("mongodb://127.0.0.1:27017/waha_fixture", {
    serverSelectionTimeoutMS: 1000,
  });
  assert.equal(client.db().collection("sessions").collectionName, "sessions");
  const record = { _id: new ObjectId(), session: "fixture" };
  assert.deepEqual(BSON.deserialize(BSON.serialize(record)), record);
  await client.close();

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waha-archive-fixture-"));
  try {
    await fs.writeFile(path.join(directory, "fixture.txt"), "synthetic archive content");
    const archive = path.join(directory, "fixture.tar");
    const restored = path.join(directory, "restored");
    await fs.mkdir(restored);
    await tar.create({ cwd: directory, file: archive }, ["fixture.txt"]);
    await tar.extract({ cwd: restored, file: archive });
    assert.equal(await fs.readFile(path.join(restored, "fixture.txt"), "utf8"), "synthetic archive content");
    process.stdout.write(JSON.stringify({ mongoBson: true, mongoLocalClient: true, archiveRoundTrip: true }) + "\n");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

verify().catch((error) => {
  process.stderr.write(String(error) + "\n");
  process.exitCode = 1;
});
