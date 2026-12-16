/**
 * Balance pre-flight for an x402 payment.
 */
import { type Account } from "../transactions/builder.js";
import { formatStx, formatSbtc } from "../utils/formatting.js";
import { getSbtcService } from "./sbtc.service.js";
import { getHiroApi } from "./hiro-api.js";
import { InsufficientBalanceError } from "../utils/errors.js";
import { resolveDefaultFee } from "../utils/fee.js";
import { detectTokenType } from "./x402-payment-options.js";

/**
 * Check if account has sufficient balance to pay for x402 endpoint.
 * @throws InsufficientBalanceError if balance is too low
 */
export async function checkSufficientBalance(
  account: Account,
  amount: string,
  asset: string,
  sponsored = false
): Promise<void> {
  const tokenType = detectTokenType(asset);
  const requiredAmount = BigInt(amount);

  if (tokenType === 'unsupported') {
    // No balance rail for third-party tokens. Refuse rather than falling
    // through to the STX check, which would validate the wrong asset (#613).
    throw new Error(
      `Cannot validate balance for asset ${asset}: this client only supports STX and sBTC payments.`
    );
  }

  if (tokenType === 'sBTC') {
    const sbtcService = getSbtcService(account.network);
    const balanceInfo = await sbtcService.getBalance(account.address);
    const balance = BigInt(balanceInfo.balance);

    if (balance < requiredAmount) {
      const shortfall = requiredAmount - balance;
      throw new InsufficientBalanceError(
        `Insufficient sBTC balance: need ${formatSbtc(amount)}, have ${formatSbtc(balanceInfo.balance)} (shortfall: ${formatSbtc(shortfall.toString())}). ` +
        `Deposit more sBTC via the bridge at https://bridge.stx.eco or use a different wallet.`,
        'sBTC',
        balanceInfo.balance,
        amount,
        shortfall.toString()
      );
    }

    // sBTC transfers are contract calls that also require STX for gas fees,
    // unless the transaction is sponsored (relay pays gas; fee: 0n).
    if (!sponsored) {
      const hiroApiForSbtc = getHiroApi(account.network);
      const stxInfoForSbtc = await hiroApiForSbtc.getStxBalance(account.address);
      const stxBalanceForSbtc = BigInt(stxInfoForSbtc.balance);
      // Same clamped fee the interceptor actually sets on the sBTC contract
      // call — so this check is exact, not a high-priority over-estimate.
      const estimatedSbtcFee = await resolveDefaultFee(account.network, "sbtc_transfer");

      if (stxBalanceForSbtc < estimatedSbtcFee) {
        const stxShortfall = estimatedSbtcFee - stxBalanceForSbtc;
        throw new InsufficientBalanceError(
          `Insufficient STX balance to cover sBTC transfer fee: need ${formatStx(estimatedSbtcFee.toString())} estimated fee, ` +
          `have ${formatStx(stxInfoForSbtc.balance)} (shortfall: ${formatStx(stxShortfall.toString())}). ` +
          `Deposit more STX or use a different wallet.`,
          'STX',
          stxInfoForSbtc.balance,
          estimatedSbtcFee.toString(),
          stxShortfall.toString()
        );
      }
    }

    return;
  }

  // STX: include estimated fee in the required amount
  const hiroApi = getHiroApi(account.network);
  const balanceInfo = await hiroApi.getStxBalance(account.address);
  const balance = BigInt(balanceInfo.balance);

  let totalRequired = requiredAmount;
  if (!sponsored) {
    // Same clamped fee the interceptor sets on the STX transfer.
    const estimatedFee = await resolveDefaultFee(account.network, "token_transfer");
    totalRequired = requiredAmount + estimatedFee;
  }

  if (balance >= totalRequired) return;

  const shortfall = totalRequired - balance;
  throw new InsufficientBalanceError(
    `Insufficient STX balance: need ${formatStx(totalRequired.toString())} (${formatStx(amount)} payment${!sponsored ? ` + estimated fee` : ''}), ` +
    `have ${formatStx(balanceInfo.balance)} (shortfall: ${formatStx(shortfall.toString())}). ` +
    `Deposit more STX or use a different wallet.`,
    'STX',
    balanceInfo.balance,
    totalRequired.toString(),
    shortfall.toString()
  );
}
