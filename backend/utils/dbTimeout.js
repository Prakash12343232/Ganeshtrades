const DEFAULT_DB_QUERY_TIMEOUT_MS = Math.max(
  500,
  Number(process.env.DB_QUERY_TIMEOUT_MS) || 10000
);

const TIMED_QUERY_OPS = [
  'find',
  'findOne',
  'findOneAndUpdate',
  'findOneAndDelete',
  'findOneAndReplace',
  'countDocuments',
  'estimatedDocumentCount',
  'distinct',
  'updateOne',
  'updateMany',
  'deleteOne',
  'deleteMany'
];

/**
 * Global Mongoose plugin that enforces a default `maxTimeMS` on every query and
 * aggregation unless the caller explicitly set a higher/custom timeout.
 */
function mongooseTimeoutPlugin(schema) {
  for (const op of TIMED_QUERY_OPS) {
    schema.pre(op, function applyDefaultQueryTimeout() {
      if (typeof this.getOptions === 'function' && this.getOptions().maxTimeMS === undefined) {
        this.maxTimeMS(DEFAULT_DB_QUERY_TIMEOUT_MS);
      }
    });
  }

  schema.pre('aggregate', function applyDefaultAggregateTimeout() {
    if (!this.options || this.options.maxTimeMS === undefined) {
      this.option({ maxTimeMS: DEFAULT_DB_QUERY_TIMEOUT_MS });
    }
  });
}

module.exports = {
  DEFAULT_DB_QUERY_TIMEOUT_MS,
  mongooseTimeoutPlugin
};
