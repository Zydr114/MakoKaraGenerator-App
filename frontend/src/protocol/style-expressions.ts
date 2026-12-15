import type { StyleColor, StyleGradientStop } from './style';

export interface StyleExpressionEvaluateRequest {
  source: string;
  expectedResult: 'color' | 'stops';
  /** 省略或 null 时使用无、单、双、三人默认情境。 */
  scenarios?: StyleColor[][] | null;
}

export interface StyleExpressionDiagnostic {
  code: string;
  message: string;
  /** 源码 UTF-16 位置。 */
  offset: number;
  length: number;
}

export interface StyleExpressionScenarioResult {
  valid: boolean;
  color?: StyleColor;
  stops?: StyleGradientStop[];
  foldedToSolid: boolean;
  diagnostics: StyleExpressionDiagnostic[];
}

export interface StyleExpressionEvaluateResponse {
  valid: boolean;
  usesPerformer: boolean;
  diagnostics: StyleExpressionDiagnostic[];
  results: StyleExpressionScenarioResult[];
}
