import {applyDecorators, BadRequestException, UseInterceptors} from "@nestjs/common";
import {Tool, type ToolOptions} from "@nestjs/mcp";
import {z} from "zod";
import {MCP_SCOPE_READ, MCP_SCOPE_WRITE} from "../mcp-auth.types";
import {McpReadAuditInterceptor} from "../mcp-read-audit.interceptor";
import type {McpCaller} from "../mcp-caller.service";

type ToolDefinition = Omit<ToolOptions, "scopes" | "annotations">;

/** A tool that changes nothing; its calls are journaled as reads. */
export function ReadTool(options: ToolDefinition): MethodDecorator {
    return applyDecorators(
        Tool({...options, scopes: [MCP_SCOPE_READ], annotations: {readOnlyHint: true, openWorldHint: false}}),
        UseInterceptors(McpReadAuditInterceptor),
    );
}

/** A tool that writes, hidden unless the user allows writes and the token carries the write scope. */
export function WriteTool(
    options: ToolDefinition,
    hints: {destructive?: boolean; idempotent?: boolean} = {},
): MethodDecorator {
    return Tool({
        ...options,
        scopes: [MCP_SCOPE_WRITE],
        annotations: {
            readOnlyHint: false,
            destructiveHint: hints.destructive ?? false,
            idempotentHint: hints.idempotent ?? false,
            openWorldHint: false,
        },
    });
}

export function assertLabelsRevealed(caller: McpCaller, what: string): void {
    if (!caller.labels.revealsLabels) {
        throw new BadRequestException(
            `${what} is unavailable: the user does not share transaction labels with MCP clients`,
        );
    }
}

export const uuid = z.uuid();

// `Date.parse` would also take "04/03/2026", and read it as April 3rd.
export const isoDate = z
    .union([z.iso.date(), z.iso.datetime({offset: true})], "Expected an ISO 8601 date, e.g. 2026-03-31")
    .describe("ISO 8601 date, e.g. 2026-03-31");

export const money = z
    .number()
    .refine((value) => Number.isFinite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, {
        message: "At most two decimal places",
    });

export const referenceName = z
    .string()
    .min(1)
    .max(50)
    .regex(/^[\p{L}\p{N}\s\-'&.,()]+$/u, "Letters, digits, spaces and - ' & . , ( ) only");

export const pagination = {
    page: z.number().int().min(1).default(1),
    pageSize: z.number().int().min(1).max(100).default(50),
};
