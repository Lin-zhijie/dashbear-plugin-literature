/**
 * 文献台插件的大核注册胶水层（唯一允许出现宿主产品名的地方）。
 *
 * 职责：从同目录 dashbear-plugin.json 读取注册清单，映射成宿主要求的插件契约对象，
 * 并把文献台内部能力原样装配进去。除此之外不做任何宿主耦合。
 */

import { readFileSync } from "node:fs";
import { createLiteraturePlugin, type CreateLiteraturePluginOptions } from "./plugin.js";
import type { DashBearPlugin, PluginManifest } from "./types/plugin-contract.js";

interface RegistrationManifest extends PluginManifest {
  schemaVersion: number;
  entry: string;
}

function readRegistrationManifest(): RegistrationManifest {
  const raw = readFileSync(new URL("../dashbear-plugin.json", import.meta.url), "utf8");
  return JSON.parse(raw) as RegistrationManifest;
}

function toPluginManifest(registration: RegistrationManifest): PluginManifest {
  const manifest: PluginManifest = {
    id: registration.id,
    ...(registration.expert ? { expert: registration.expert } : {}),
    displayName: registration.displayName,
    standaloneName: registration.standaloneName,
    version: registration.version,
    description: registration.description,
    workspaceDir: registration.workspaceDir,
    defaultProtection: registration.defaultProtection,
    uiIcon: registration.uiIcon,
    layer1: registration.layer1,
    standaloneCommand: registration.standalone?.commandHint ?? `node ${registration.standalone?.cliEntry ?? "dist/standalone/cli.js"}`,
  };
  if(registration.cli)manifest.cli=registration.cli;
  if (registration.ui) manifest.ui = registration.ui;
  if (registration.standalone) manifest.standalone = registration.standalone;
  if (registration.overview) manifest.overview = registration.overview;
  if (registration.artifactWorkspace) manifest.artifactWorkspace = registration.artifactWorkspace;
  return manifest;
}

export function createDashBearPlugin(options: CreateLiteraturePluginOptions = {}): DashBearPlugin {
  const registration = readRegistrationManifest();
  return createLiteraturePlugin({ ...options, manifest: toPluginManifest(registration) });
}

export default createDashBearPlugin;
