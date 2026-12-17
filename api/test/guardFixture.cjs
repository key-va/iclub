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
const load = Module._load;
try {
    Module._load = function (name, ...args) {
        if (name === "@azure/data-tables") return { TableClient };
        if (name === "@azure/identity") return { DefaultAzureCredential: class {} };
        return load.call(this, name, ...args);
    };
    module.exports = { rows, ...require("../dist/src/services/operationGuard") };
} finally {
    Module._load = load;
}
