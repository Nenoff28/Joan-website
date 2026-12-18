import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { publicProcedure } from "./_core/trpc";
import {
  assertCustomerAuthRateLimit,
  PASSWORD_MIN_LENGTH,
  registerCustomerAccount,
} from "./customerAccounts";
import { getGoogleCustomerAuthStatus } from "./googleCustomerAuth";
import { clientAddress } from "./_core/clientAddress";
import { isTrustedMutationOrigin } from "./permissionProcedures";

const customerRegistrationInput = z.object({
  firstName: z.string().trim().min(1).max(160),
  lastName: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(320),
  phone: z.string().trim().max(64).nullable().optional(),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(256),
  acceptedTerms: z.literal(true),
}).strict();

/** Customer auth mutations use exactly the same origin rule as admin mutations (permissionProcedures.ts). */
export function assertCustomerSameOrigin(request: { headers: Record<string, string | string[] | undefined> }) {
  if (!isTrustedMutationOrigin(request)) throw new TRPCError({ code: "FORBIDDEN", message: "Невалидна заявка." });
}

function authError(error: unknown) {
  if (error instanceof TRPCError) return error;
  return new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : "Регистрацията не е успешна." });
}

export const additionalCustomerProcedures = {
  register: publicProcedure.input(customerRegistrationInput).mutation(async ({ input, ctx }) => {
    assertCustomerSameOrigin(ctx.req);
    const emailKey = input.email.trim().toLocaleLowerCase("en-US");
    try {
      assertCustomerAuthRateLimit(`registration:ip:${clientAddress(ctx.req)}`);
      assertCustomerAuthRateLimit(`registration:email:${emailKey}`);
      return await registerCustomerAccount(input, ctx.res);
    } catch (error) {
      throw authError(error);
    }
  }),
  googleStatus: publicProcedure.query(() => getGoogleCustomerAuthStatus()),
};

