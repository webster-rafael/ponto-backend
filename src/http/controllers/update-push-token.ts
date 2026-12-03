import { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "@/lib/prisma";

export async function updatePushToken(request: FastifyRequest, reply: FastifyReply) {
  const bodySchema = z.object({
    pushToken: z.string().nullable(),
  });

  const { pushToken } = bodySchema.parse(request.body);
  const userId = (request.user as any).sub;

  // Um push token identifica o aparelho, não a pessoa. Se outra conta já
  // entrou neste celular, o token dela continua apontando pra cá e as
  // notificações dessa outra pessoa aparecem no aparelho de quem está logado
  // agora. Por isso, ao salvar, o token sai de qualquer outro usuário: ele fica
  // só com a última conta que entrou no aparelho.
  await prisma.$transaction([
    ...(pushToken
      ? [
          prisma.user.updateMany({
            where: { push_token: pushToken, id: { not: userId } },
            data: { push_token: null },
          }),
        ]
      : []),
    prisma.user.update({
      where: { id: userId },
      data: { push_token: pushToken },
    }),
  ]);

  return reply.status(204).send();
}
