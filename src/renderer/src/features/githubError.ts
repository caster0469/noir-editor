import type { GitHubAuthError } from '../../../shared/ipc'
import { locale } from '../locales'

export function isGitHubRateLimitError(message: string): boolean {
  const lower = message.toLowerCase()
  return lower.includes('secondary rate limit') || lower.includes('rate limit')
}

export function formatGitHubError(error: GitHubAuthError): string {
  switch (error.code) {
    case 'missingClientId':
      return locale.t('github.errors.missingClientId')
    case 'noPendingFlow':
      return locale.t('github.errors.noPendingFlow')
    case 'notAuthenticated':
      return locale.t('github.errors.notAuthenticated')
    case 'invalidUrl':
      return locale.t('github.errors.invalidUrl')
    case 'keychain':
      return locale.t('github.errors.keychain', { message: error.message })
    case 'network':
      if (isGitHubRateLimitError(error.message)) {
        return locale.t('github.errors.rateLimit')
      }
      return locale.t('github.errors.network', { message: error.message })
    case 'api':
      if (isGitHubRateLimitError(error.message)) {
        return locale.t('github.errors.rateLimit')
      }
      return locale.t('github.errors.api', { message: error.message })
  }
}
