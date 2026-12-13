export const D1_MAX_BOUND_PARAMETERS = 100

export function chunkRowsForParameterLimit<T>(
  rows: T[],
  parametersPerRow: number,
  limit = D1_MAX_BOUND_PARAMETERS,
): T[][] {
  if (!Number.isInteger(parametersPerRow) || parametersPerRow < 1 || parametersPerRow > limit) {
    throw new Error('invalid_parameters_per_row')
  }
  const chunkSize = Math.floor(limit / parametersPerRow)
  const chunks: T[][] = []
  for (let index = 0; index < rows.length; index += chunkSize) {
    chunks.push(rows.slice(index, index + chunkSize))
  }
  return chunks
}
