const Module = require("node:module");
const assert = require("node:assert/strict");
const rows = new Map();
let version = 0;
class TableClient {
    constructor(url, table) { assert.equal(table, "ops"); }
    async createEntity(row) {
        assert.equal(row.partitionKey, "operation_guard");
        if (rows.has(row.rowKey)) throw { statusCode: 409 };
        const saved = { ...row, etag: String(++version) };
        rows.set(row.rowKey, saved);
        return saved;
    }
    async getEntity(pk, id) {
        if (!rows.has(id)) throw { statusCode: 404 };
        return { ...rows.get(id) };
    }
    async deleteEntity(pk, id, { etag }) {
        if (rows.get(id)?.etag !== etag) throw { statusCode: 412 };
        rows.delete(id);
    }
    async updateEntity(row, mode, options) {
        assert.equal(mode, "Replace");
        if (rows.get(row.rowKey)?.etag !== options.etag) throw { statusCode: 412 };
        rows.delete(row.rowKey);
        return this.createEntity(row);
    }
}
const recovery = new Map();
class RecoveryTable {
    constructor(url, table) { assert.equal(table, "ops"); }
    async getEntity(pk, id) {
        const row = recovery.get(pk + "/" + id);
        if (!row) throw { statusCode: 404 };
        return { ...row };
    }
    async createEntity(row) {
        if (recovery.has(row.partitionKey + "/" + row.rowKey)) throw { statusCode: 409 };
        return this.upsertEntity(row, "Replace");
    }
    async upsertEntity(row, mode) {
        assert.equal(mode, "Replace");
        const saved = { ...row, etag: String(++version) };
        recovery.set(row.partitionKey + "/" + row.rowKey, saved);
        return saved;
    }
    async deleteEntity(pk, id, { etag }) {
        const row = await this.getEntity(pk, id);
        if (row.etag !== etag) throw { statusCode: 412 };
        recovery.delete(pk + "/" + id);
    }
    async *listEntities({ queryOptions }) {
        for (const row of recovery.values()) if (row.partitionKey === queryOptions.filter) yield row;
    }
}
const load = Module._load;
try {
    Module._load = function (name, ...args) {
        if (name === "@azure/data-tables") return { TableClient };
        if (name === "@azure/identity") return { DefaultAzureCredential: class {} };
        return load.call(this, name, ...args);
    };
    module.exports = { rows, recovery, ...require("../dist/src/services/operationGuard") };
    Module._load = function (name, ...args) {
        if (name === "@azure/data-tables") return { TableClient: RecoveryTable, odata: (_, pk) => pk };
        if (name === "@azure/identity") return { DefaultAzureCredential: class {} };
        return load.call(this, name, ...args);
    };
    require("../dist/src/services/recovery");
    require("node:test").beforeEach(() => recovery.clear());
} finally {
    Module._load = load;
}
