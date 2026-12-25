import type { ApiKeyRecord } from "./api-keys.js";

export interface BudgetCheckResult {
  allowed: boolean;
  reason?: string;
  tokenUsagePercent: number;
  costUsagePercent: number;
  alertThreshold?: number;
}

export interface GlobalBudget {
  monthlyUsd?: number;
  monthlyTokens?: number;
}

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth()}`;
}

export class BudgetEnforcer {
  private globalBudget: GlobalBudget;
  private globalTokensUsed = 0;
  private globalCostUsed = 0;
  private month = currentMonth();

  constructor(globalBudget?: GlobalBudget) {
    this.globalBudget = globalBudget ?? {};
  }

  checkBudget(apiKey: ApiKeyRecord): BudgetCheckResult {
    // Check per-key token budget
    const tokenUsagePercent = apiKey.monthlyTokenBudget
      ? (apiKey.tokensUsedThisMonth / apiKey.monthlyTokenBudget) * 100
      : 0;

    if (apiKey.monthlyTokenBudget && apiKey.tokensUsedThisMonth >= apiKey.monthlyTokenBudget) {
      return {
        allowed: false,
        reason: `Monthly token budget exceeded (${apiKey.tokensUsedThisMonth}/${apiKey.monthlyTokenBudget})`,
        tokenUsagePercent: 100,
        costUsagePercent: this.getCostPercent(apiKey),
      };
    }

    // Check per-key cost budget
    const costUsagePercent = this.getCostPercent(apiKey);
    if (apiKey.monthlyCostBudgetUsd && apiKey.costUsedThisMonthUsd >= apiKey.monthlyCostBudgetUsd) {
      return {
        allowed: false,
        reason: `Monthly cost budget exceeded ($${apiKey.costUsedThisMonthUsd.toFixed(4)}/$${apiKey.monthlyCostBudgetUsd})`,
        tokenUsagePercent,
        costUsagePercent: 100,
      };
    }

    // Check global budget
    const globalReason = this.checkGlobalBudget();
    if (globalReason) {
      return { allowed: false, reason: globalReason, tokenUsagePercent, costUsagePercent };
    }

    // Check alert thresholds
    let alertThreshold: number | undefined;
    if (tokenUsagePercent >= 95 || costUsagePercent >= 95) {
      alertThreshold = 95;
    } else if (tokenUsagePercent >= 80 || costUsagePercent >= 80) {
      alertThreshold = 80;
    }

    return {
      allowed: true,
      tokenUsagePercent,
      costUsagePercent,
      alertThreshold,
    };
  }

  /** The reason the global budget is spent, or undefined while there is some left. Applies to every caller. */
  checkGlobalBudget(): string | undefined {
    this.rollMonth();
    const { monthlyUsd, monthlyTokens } = this.globalBudget;
    if (monthlyUsd && this.globalCostUsed >= monthlyUsd) return "Global monthly cost budget exceeded";
    if (monthlyTokens && this.globalTokensUsed >= monthlyTokens) return "Global monthly token budget exceeded";
    return undefined;
  }

  recordGlobalUsage(tokens: number, costUsd: number): void {
    this.rollMonth();
    this.globalTokensUsed += tokens;
    this.globalCostUsed += costUsd;
  }

  getGlobalUsage(): { tokensUsed: number; costUsed: number; budget: GlobalBudget } {
    this.rollMonth();
    return {
      tokensUsed: this.globalTokensUsed,
      costUsed: this.globalCostUsed,
      budget: this.globalBudget,
    };
  }

  private rollMonth(): void {
    const month = currentMonth();
    if (month === this.month) return;
    this.month = month;
    this.globalTokensUsed = 0;
    this.globalCostUsed = 0;
  }

  private getCostPercent(apiKey: ApiKeyRecord): number {
    return apiKey.monthlyCostBudgetUsd
      ? (apiKey.costUsedThisMonthUsd / apiKey.monthlyCostBudgetUsd) * 100
      : 0;
  }
}
