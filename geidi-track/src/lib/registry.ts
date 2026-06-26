// C:\itel\geidi-track\src\lib\registry.ts
import type { Instance } from "@prisma/client";
import { prisma } from "./db";

export type InstanceInput = Omit<Instance, "id" | "enabled" | "createdAt" | "updatedAt"> & {
  enabled?: boolean;
};

export function listInstances(): Promise<Instance[]> {
  return prisma.instance.findMany({ orderBy: { createdAt: "asc" } });
}
export function getInstance(id: string): Promise<Instance | null> {
  return prisma.instance.findUnique({ where: { id } });
}
export function getInstanceByClientRef(clientRef: string): Promise<Instance | null> {
  return prisma.instance.findUnique({ where: { clientRef } });
}
export function createInstance(data: InstanceInput): Promise<Instance> {
  return prisma.instance.create({ data });
}
export function updateInstance(id: string, data: Partial<InstanceInput>): Promise<Instance> {
  return prisma.instance.update({ where: { id }, data });
}
