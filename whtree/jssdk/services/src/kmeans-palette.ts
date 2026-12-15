export type PaletteColor = { r: number; g: number; b: number };

export type KMeansPaletteOptions = {
  /** Maximum number of colors to return */
  clusterCount: number;
  /** Ignore pixels with an alpha below this value */
  minimumAlpha: number;
  /** Maximum number of k-means rounds */
  maxIterations: number;
  /** Position of the first cluster's pixel among the counted pixels, from 0 (the first) to 1 (exclusive) */
  initialPoint: number;
};

/** Quantize an image to a palette with the k-means algorithm. This is a port of Drawlib's KMeansQuantize
    (drawlib/drawlibv2/kmeansquantize.cpp), which HareScript uses to find the dominant color of an image.

    It takes the pixel at initialPoint as the first cluster, then repeatedly adds the color furthest from all existing
    clusters as the next cluster (like k-means++, except that it simply picks the furthest color). Then it runs the k-means
    algorithm: in every round, each cluster's color becomes the average of the pixels closest to it. It stops when no pixel
    changes cluster id, or after maxIterations rounds. As the clusters are re-sorted every round, a cluster id can change
    without any pixel moving, so it often runs all maxIterations rounds.

    Unlike Drawlib it calculates with doubles instead of floats, so a pixel that lies (almost) exactly between two clusters
    may end up in the other one. And JavaScript's sort is stable where Drawlib's std::sort is not, so clusters with exactly
    the same number of pixels may end up in a different order, which can give a different dominant color.

    @param pixels - RGBA pixels, 4 bytes per pixel
    @returns The colors of the clusters, sorted by their number of pixels (descending), so the first color is the dominant color.
      Empty if no pixel has an alpha of at least minimumAlpha
*/
export function getKMeansPalette(pixels: Uint8Array, options: KMeansPaletteOptions): PaletteColor[] {
  if (!(options.maxIterations >= 1))
    throw new Error(`maxIterations must be at least 1, got ${options.maxIterations}`);
  if (!(options.initialPoint >= 0 && options.initialPoint < 1))
    throw new Error(`initialPoint must be at least 0 and less than 1, got ${options.initialPoint}`);

  const r: number[] = [], g: number[] = [], b: number[] = [];
  for (let pos = 0; pos + 3 < pixels.length; pos += 4)
    if (pixels[pos + 3] >= options.minimumAlpha) {
      r.push(pixels[pos]);
      g.push(pixels[pos + 1]);
      b.push(pixels[pos + 2]);
    }

  const count = r.length;
  if (!count)
    return [];

  const minDistSq = new Float64Array(count).fill(Infinity);
  const best = new Int32Array(count).fill(-1);
  const lastBest = new Int32Array(count);

  type Cluster = PaletteColor & { n: number };

  const updateNearestCluster = (cluster: Cluster, id: number) => {
    for (let i = 0; i < count; ++i) {
      const diffR = r[i] - cluster.r, diffG = g[i] - cluster.g, diffB = b[i] - cluster.b;
      //Cheap approximation of the color difference, see https://en.wikipedia.org/wiki/Color_difference
      const distSq = 2 * diffR * diffR + 4 * diffG * diffG + 3 * diffB * diffB;
      if (minDistSq[i] > distSq) {
        minDistSq[i] = distSq;
        best[i] = id;
      }
    }
  };

  const initial = Math.min(Math.floor(options.initialPoint * count), count - 1);
  let clusters: Cluster[] = [{ r: r[initial], g: g[initial], b: b[initial], n: 0 }];
  updateNearestCluster(clusters[0], 0);

  //Add the pixel that lies furthest from the existing clusters as the next cluster
  for (let id = 1; id < options.clusterCount; ++id) {
    let furthest = 0;
    for (let i = 1; i < count; ++i)
      if (minDistSq[i] > minDistSq[furthest])
        furthest = i;
    if (minDistSq[furthest] === 0)
      break; //every pixel already has the exact color of a cluster

    const cluster = { r: r[furthest], g: g[furthest], b: b[furthest], n: 0 };
    clusters.push(cluster);
    updateNearestCluster(cluster, id);
  }

  for (let round = 0; round < options.maxIterations && round < 1000; ++round) {
    for (const cluster of clusters)
      Object.assign(cluster, { r: 0, g: 0, b: 0, n: 0 });

    for (let i = 0; i < count; ++i) {
      const cluster = clusters[best[i]];
      cluster.r += r[i];
      cluster.g += g[i];
      cluster.b += b[i];
      ++cluster.n;

      minDistSq[i] = Infinity;
      lastBest[i] = best[i];
      best[i] = -1;
    }

    //Sort on pixel count, descending, and remove clusters without pixels
    clusters = clusters.filter(cluster => cluster.n > 0).sort((lhs, rhs) => rhs.n - lhs.n);
    clusters.forEach((cluster, id) => {
      cluster.r /= cluster.n;
      cluster.g /= cluster.n;
      cluster.b /= cluster.n;
      updateNearestCluster(cluster, id);
    });

    //lastBest holds the cluster ids from before the sort above and best those from after it, so a reordering counts as a
    //change too. Drawlib does the same, so keep it this way to get the same colors as native HareScript
    if (best.every((id, i) => id === lastBest[i]))
      break;
  }

  return clusters.map(cluster => ({ r: Math.floor(cluster.r), g: Math.floor(cluster.g), b: Math.floor(cluster.b) }));
}
