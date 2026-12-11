import type { PackageFile, PackageSpec } from "@galley/compiler";
/** Only package identity crosses to the parent. Registry URLs, integrity and
 * validation limits remain parent-owned operator configuration. */
export interface PackageFilesRequest {
  type: "package_files_request";
  jobId: number;
  requestId: number;
  spec: PackageSpec;
}
export interface PackageFilesReply {
  type: "package_files_reply";
  requestId: number;
  files?: PackageFile[];
  error?: string;
  busy?: boolean;
}
export interface CompileStarted {
  type: "compile_started";
  jobId: number;
}
