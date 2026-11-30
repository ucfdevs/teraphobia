// Builds each model's MongoDB indexes at startup. A failed build is logged instead of thrown, so bad data
// (like two accounts with the same username, which took the live server down on Nov 29) can't stop the
// server from starting. Returns the models whose indexes failed.
export interface Indexed {
  modelName: string
  init(): Promise<unknown>
}

export async function buildIndexes(models: Indexed[], log: (message: string) => void = console.error) {
  const results = await Promise.allSettled(models.map((model) => model.init()))
  const failed: string[] = []
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') return
    failed.push(models[i].modelName)
    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason)
    log(`Index build failed for ${models[i].modelName}: ${reason}`)
  })
  return failed
}
