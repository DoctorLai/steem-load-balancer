// Resolve with the first `k` fulfilled values in fulfilment order. Rejections
// are ignored; if fewer than `k` promises fulfil, resolve with those that did.
async function firstKFulfilled(promises, k) {
  return new Promise((resolve) => {
    const fulfilled = [];
    let settledCount = 0;
    const total = promises.length;

    if (k <= 0) return resolve([]);
    if (total === 0) return resolve([]);

    promises.forEach((p) => {
      Promise.resolve(p)
        .then((value) => {
          fulfilled.push(value);
          if (fulfilled.length === k) {
            resolve(fulfilled.slice());
          }
        })
        .catch(() => {})
        .finally(() => {
          settledCount++;
          if (settledCount === total && fulfilled.length < k) {
            resolve(fulfilled.slice());
          }
        });
    });
  });
}

function delay(value, ms, shouldReject = false) {
  return new Promise((resolve, reject) =>
    setTimeout(() => (shouldReject ? reject(value) : resolve(value)), ms),
  );
}

export { firstKFulfilled, delay };
