import React, { useState, useCallback, useMemo, useRef } from 'react';
import type { BNGLModel, SimulationResults } from '../../types';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { Input } from '../ui/Input';
import { ResultsExportControl } from '../ResultsExportDialog';
import { createStructuredAnalysisResultsExportDescriptor } from '../../services/resultsExport';

// Constraint operators
export type ConstraintOperator = '<' | '<=' | '>' | '>=' | '==' | 'constant';

export interface VerificationConstraint {
    id: string;
    observable: string;
    operator: ConstraintOperator;
    value: string; // Can be a number or reference like "Initial(X)"
    tolerance?: number; // For 'constant' and '==' operators
}

export interface VerificationConstraintValidation {
    valueError: string | null;
    toleranceError: string | null;
}

export function operatorUsesTolerance(operator: ConstraintOperator): boolean {
    return operator === '==' || operator === 'constant';
}

export function validateVerificationConstraint(
    constraint: Pick<VerificationConstraint, 'operator' | 'value' | 'tolerance'>,
    observableNames: readonly string[],
): VerificationConstraintValidation {
    let valueError: string | null = null;
    if (constraint.operator !== 'constant') {
        const trimmed = constraint.value.trim();
        if (!trimmed) {
            valueError = 'Enter a target number (e.g. 100) or Initial(ObservableName).';
        } else if (/^initial\(/i.test(trimmed)) {
            const refMatch = trimmed.match(/^initial\(\s*([^)]+?)\s*\)$/i);
            const refObs = refMatch?.[1]?.trim();
            if (!refObs) {
                valueError = `Invalid initial reference "${constraint.value}". Use Initial(ObservableName).`;
            } else if (observableNames.length > 0 && !observableNames.includes(refObs)) {
                valueError = `Observable "${refObs}" referenced by ${trimmed} is not in this model.`;
            }
        } else if (!Number.isFinite(Number(trimmed))) {
            valueError = `Invalid value "${constraint.value}". Enter a finite number or Initial(ObservableName).`;
        }
    }

    let toleranceError: string | null = null;
    if (operatorUsesTolerance(constraint.operator) && constraint.tolerance !== undefined) {
        if (!Number.isFinite(constraint.tolerance) || constraint.tolerance < 0) {
            toleranceError = 'Tolerance must be a non-negative number (e.g. 0.01).';
        }
    }

    return { valueError, toleranceError };
}

type Constraint = VerificationConstraint;

interface ConstraintResult {
    constraintId: string;
    passed: boolean;
    failedAt?: number; // Time point where it failed
    message: string;
}

interface VerificationTabProps {
    model: BNGLModel | null;
    results?: SimulationResults | null;
    modelSource?: string | null;
}

const OPERATORS: { value: ConstraintOperator; label: string }[] = [
    { value: '<', label: '< (Less than)' },
    { value: '<=', label: '≤ (Less or equal)' },
    { value: '>', label: '> (Greater than)' },
    { value: '>=', label: '≥ (Greater or equal)' },
    { value: '==', label: '= (Equal to)' },
    { value: 'constant', label: 'Constant (Mass Conservation)' },
];

export const VerificationTab: React.FC<VerificationTabProps> = ({ model, results, modelSource }) => {
    const [constraints, setConstraints] = useState<Constraint[]>([]);
    const nextConstraintIdRef = useRef(1);
    const [manualVerifiedResults, setManualVerifiedResults] = useState<{
        resultsRef: SimulationResults | null | undefined;
        items: ConstraintResult[];
    } | null>(null);

    // Get observable names from model (empty if model is null)
    const observableNames = useMemo(
        () => model?.observables.map(obs => obs.name) ?? [],
        [model],
    );
    const observableKey = observableNames.join('\0');
    const [prevObservableKey, setPrevObservableKey] = useState(observableKey);

    if (prevObservableKey !== observableKey) {
        setPrevObservableKey(observableKey);
        const validSet = new Set(observableNames);
        setConstraints((prev) => {
            const next = prev.filter((c) => validSet.has(c.observable));
            return next.length === prev.length ? prev : next;
        });
        setManualVerifiedResults(null);
    }

    // Add a new constraint
    const addConstraint = useCallback(() => {
        const newConstraint: Constraint = {
            id: `constraint_${Date.now()}_${nextConstraintIdRef.current++}`,
            observable: observableNames[0] || '',
            operator: '<',
            value: '100',
            tolerance: 0.01,
        };
        setConstraints(prev => [...prev, newConstraint]);
        setManualVerifiedResults(null);
    }, [observableNames]);

    // Remove a constraint
    const removeConstraint = useCallback((id: string) => {
        setConstraints(prev => prev.filter(c => c.id !== id));
        setManualVerifiedResults(null);
    }, []);

    // Update a constraint
    const updateConstraint = useCallback((id: string, field: keyof Constraint, value: string | number | undefined) => {
        setConstraints(prev => prev.map(c =>
            c.id === id ? { ...c, [field]: value } : c
        ));
        setManualVerifiedResults(null);
    }, []);

    // Evaluate a single constraint against the simulation results
    const evaluateConstraint = useCallback((constraint: Constraint): ConstraintResult => {
        if (!results || !results.data || results.data.length === 0) {
            return {
                constraintId: constraint.id,
                passed: false,
                message: 'No simulation results available',
            };
        }

        // Check if observable exists in headers
        const obsName = constraint.observable;
        if (!results.headers.includes(obsName)) {
            return {
                constraintId: constraint.id,
                passed: false,
                message: `Observable "${obsName}" not found in results`,
            };
        }

        // Extract values for this observable from data
        const values = results.data.map(row => row[obsName]);
        const timeValues = results.data.map(row => row['time'] ?? row['Time'] ?? 0);

        const initialOwnValue = values[0];
        if (typeof initialOwnValue !== 'number' || !Number.isFinite(initialOwnValue)) {
            return {
                constraintId: constraint.id,
                passed: false,
                message: `Initial value for "${obsName}" is unavailable`,
            };
        }

        // Parse the constraint target value (unused for 'constant' operator)
        let targetValue = initialOwnValue;
        if (constraint.operator !== 'constant') {
            const trimmedValue = constraint.value.trim();
            if (/^initial\(/i.test(trimmedValue)) {
                const refMatch = trimmedValue.match(/^initial\(\s*([^)]+?)\s*\)$/i);
                const refObs = refMatch?.[1]?.trim();
                if (!refObs) {
                    return {
                        constraintId: constraint.id,
                        passed: false,
                        message: `Invalid initial reference: "${constraint.value}"`,
                    };
                }
                if (!results.headers.includes(refObs)) {
                    return {
                        constraintId: constraint.id,
                        passed: false,
                        message: `Observable "${refObs}" referenced by ${trimmedValue} not found in results`,
                    };
                }
                const refInitial = results.data[0]?.[refObs];
                if (typeof refInitial !== 'number' || !Number.isFinite(refInitial)) {
                    return {
                        constraintId: constraint.id,
                        passed: false,
                        message: `Initial value for "${refObs}" is unavailable`,
                    };
                }
                targetValue = refInitial;
            } else {
                targetValue = trimmedValue === '' ? NaN : Number(trimmedValue);
                if (!Number.isFinite(targetValue)) {
                    return {
                        constraintId: constraint.id,
                        passed: false,
                        message: `Invalid value: "${constraint.value}"`,
                    };
                }
            }
        }

        const usesTolerance = operatorUsesTolerance(constraint.operator);
        const rawTolerance = constraint.tolerance;
        const tolerance =
            rawTolerance === undefined || Number.isNaN(rawTolerance) ? 0.01 : rawTolerance;
        if (usesTolerance && (!Number.isFinite(tolerance) || tolerance < 0)) {
            return {
                constraintId: constraint.id,
                passed: false,
                message: `Invalid tolerance: "${rawTolerance}" (must be non-negative)`,
            };
        }

        // Check constraint at each time point
        for (let i = 0; i < values.length; i++) {
            const currentValue = values[i];
            const timePoint = timeValues[i];
            if (typeof currentValue !== 'number' || !Number.isFinite(currentValue)) {
                return {
                    constraintId: constraint.id,
                    passed: false,
                    failedAt: timePoint,
                    message: `Failed at t=${Number(timePoint).toFixed(4)}: ${constraint.observable} is non-finite`,
                };
            }
            let passes = false;

            switch (constraint.operator) {
                case '<':
                    passes = currentValue < targetValue;
                    break;
                case '<=':
                    passes = currentValue <= targetValue;
                    break;
                case '>':
                    passes = currentValue > targetValue;
                    break;
                case '>=':
                    passes = currentValue >= targetValue;
                    break;
                case '==':
                    passes = Math.abs(currentValue - targetValue) <= tolerance * Math.max(1, Math.abs(targetValue));
                    break;
                case 'constant': {
                    // For constant, compare to initial value with tolerance
                    passes = Math.abs(currentValue - initialOwnValue) <= tolerance * Math.max(1, Math.abs(initialOwnValue));
                    break;
                }
            }

            if (!passes) {
                const expectedStr = constraint.operator === 'constant'
                    ? `constant (initial = ${initialOwnValue.toFixed(4)})`
                    : `${constraint.operator} ${targetValue}`;
                return {
                    constraintId: constraint.id,
                    passed: false,
                    failedAt: timePoint,
                    message: `Failed at t=${Number(timePoint).toFixed(4)}: ${constraint.observable} = ${currentValue.toFixed(4)}, expected ${expectedStr}`,
                };
            }
        }

        return {
            constraintId: constraint.id,
            passed: true,
            message: 'Passed all time points',
        };
    }, [results]);

    // Auto-compute verification results when active simulation results and constraints exist.
    // Clears automatically whenever simulation results become null/empty or constraints are pruned.
    const computedVerificationResults = useMemo<ConstraintResult[]>(() => {
        if (!results || !results.data || results.data.length === 0 || constraints.length === 0) {
            return [];
        }
        return constraints.map(evaluateConstraint);
    }, [constraints, evaluateConstraint, results]);

    const verificationResults = useMemo<ConstraintResult[]>(() => {
        if (manualVerifiedResults && manualVerifiedResults.resultsRef === results) {
            return manualVerifiedResults.items;
        }
        return computedVerificationResults;
    }, [computedVerificationResults, manualVerifiedResults, results]);

    const validationById = useMemo(() => {
        const map = new Map<string, VerificationConstraintValidation>();
        for (const constraint of constraints) {
            map.set(constraint.id, validateVerificationConstraint(constraint, observableNames));
        }
        return map;
    }, [constraints, observableNames]);

    const validationErrors = useMemo(() => {
        const messages: string[] = [];
        constraints.forEach((constraint, idx) => {
            const v = validationById.get(constraint.id);
            if (v?.valueError) messages.push(`Row ${idx + 1} (${constraint.observable || 'Observable'}): ${v.valueError}`);
            if (v?.toleranceError) messages.push(`Row ${idx + 1} (${constraint.observable || 'Observable'}): ${v.toleranceError}`);
        });
        return messages;
    }, [constraints, validationById]);

    const hasValidationErrors = validationErrors.length > 0;
    const hasSimulationData = Boolean(results && results.data && results.data.length > 0);

    // Explicit re-verification trigger for the Run Verification button
    const runVerification = useCallback(() => {
        if (!results || !results.data || results.data.length === 0 || constraints.length === 0 || hasValidationErrors) {
            setManualVerifiedResults(null);
            return;
        }
        setManualVerifiedResults({
            resultsRef: results,
            items: constraints.map(evaluateConstraint),
        });
    }, [constraints, evaluateConstraint, hasValidationErrors, results]);

    const passedCount = verificationResults.filter(r => r.passed).length;
    const failedCount = verificationResults.filter(r => !r.passed).length;

    const exportRows = useMemo(() => constraints.map((constraint) => {
        const result = verificationResults.find((candidate) => candidate.constraintId === constraint.id);
        return {
            constraint_id: constraint.id,
            observable: constraint.observable,
            operator: constraint.operator,
            value: constraint.value,
            tolerance: constraint.tolerance ?? 0.01,
            passed: result?.passed ?? false,
            failed_at: result?.failedAt ?? '',
            message: result?.message ?? 'Not verified',
        };
    }), [constraints, verificationResults]);
    const exportDescriptor = useMemo(() => {
        if (!results || verificationResults.length === 0 || exportRows.length === 0 || hasValidationErrors) return null;
        const headers = ['constraint_id', 'observable', 'operator', 'value', 'tolerance', 'passed', 'failed_at', 'message'];
        return createStructuredAnalysisResultsExportDescriptor({
            analysisType: 'Model verification',
            filenamePrefix: 'verification',
            result: { constraints, verificationResults },
            resultFileName: 'verification-result',
            resultLabel: 'Constraint verification results',
            resultDescription: 'Constraint definitions and pass/fail outcomes evaluated against the completed simulation.',
            modelSource,
            settings: { constraintCount: constraints.length },
            fullTable: {
                path: 'data/verification-results.csv',
                label: 'All verification results',
                description: 'Every defined constraint and its completed verification outcome.',
                rows: exportRows,
                headers,
            },
            currentTable: {
                path: 'data/current-view.csv',
                label: 'Current verification view',
                description: 'The verification table currently displayed in the tab.',
                rows: exportRows,
                headers,
            },
        });
    }, [constraints, exportRows, hasValidationErrors, modelSource, results, verificationResults]);

    return (
        <div className="flex flex-col h-full gap-4 p-4">
            {/* Header */}
            <div className="flex items-center justify-between">
                <div>
                    <h3 className="text-lg font-semibold text-slate-700 dark:text-slate-200">
                        Model Constraints
                    </h3>
                    <p className="text-sm text-slate-500 dark:text-slate-400">
                        Define constraints to verify model behavior (e.g., mass conservation).
                    </p>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                    {exportDescriptor && <ResultsExportControl descriptor={exportDescriptor} className="px-3 py-1.5 text-xs" />}
                    <Button onClick={addConstraint} disabled={observableNames.length === 0}>
                        + Add Constraint
                    </Button>
                </div>
            </div>

            {observableNames.length === 0 && (
                <div className="p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-md">
                    <p className="text-sm text-yellow-700 dark:text-yellow-300">
                        No observables defined in the model. Add observables to create constraints.
                    </p>
                </div>
            )}

            {/* Constraints Table */}
            {constraints.length > 0 && (
                <div className="flex-1 overflow-auto">
                    <table className="w-full border-collapse">
                        <thead>
                            <tr className="bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-800">
                                <th scope="col" className="p-2 text-left text-xs font-semibold text-slate-600 dark:text-slate-300 border-b">Observable</th>
                                <th scope="col" className="p-2 text-left text-xs font-semibold text-slate-600 dark:text-slate-300 border-b">Operator</th>
                                <th scope="col" className="p-2 text-left text-xs font-semibold text-slate-600 dark:text-slate-300 border-b">Value</th>
                                <th scope="col" className="p-2 text-left text-xs font-semibold text-slate-600 dark:text-slate-300 border-b">Tolerance</th>
                                <th scope="col" className="p-2 text-left text-xs font-semibold text-slate-600 dark:text-slate-300 border-b">Status</th>
                                <th scope="col" className="p-2 text-center text-xs font-semibold text-slate-600 dark:text-slate-300 border-b">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {(() => {
                                // Optimization: Build a lookup map to avoid O(N^2) search inside the map loop
                                const resultsMap = new Map(verificationResults.map(r => [r.constraintId, r]));
                                return constraints.map((constraint) => {
                                    const result = resultsMap.get(constraint.id);
                                    const validation = validationById.get(constraint.id);
                                    const usesTolerance = operatorUsesTolerance(constraint.operator);
                                    return (
                                        <tr key={constraint.id} className="border-b border-slate-200 dark:border-slate-700 dark:border-slate-700 hover:bg-slate-50 dark:bg-slate-900/50 dark:hover:bg-slate-800/50">
                                        <td className="p-2">
                                            <Select
                                                value={constraint.observable}
                                                onChange={(e) => updateConstraint(constraint.id, 'observable', e.target.value)}
                                                aria-label="Constraint observable"
                                            >
                                                {observableNames.map(name => (
                                                    <option key={name} value={name}>{name}</option>
                                                ))}
                                            </Select>
                                        </td>
                                        <td className="p-2">
                                            <Select
                                                value={constraint.operator}
                                                onChange={(e) => updateConstraint(constraint.id, 'operator', e.target.value as ConstraintOperator)}
                                                aria-label="Constraint operator"
                                            >
                                                {OPERATORS.map(op => (
                                                    <option key={op.value} value={op.value}>{op.label}</option>
                                                ))}
                                            </Select>
                                        </td>
                                        <td className="p-2">
                                            <Input
                                                type="text"
                                                value={constraint.value}
                                                onChange={(e) => updateConstraint(constraint.id, 'value', e.target.value)}
                                                placeholder="e.g., 100 or Initial(X)"
                                                className={`w-32 ${validation?.valueError ? 'border-red-500 focus:border-red-500 focus:ring-red-500' : ''}`}
                                                disabled={constraint.operator === 'constant'}
                                                aria-label="Constraint value"
                                                aria-invalid={Boolean(validation?.valueError) || undefined}
                                            />
                                        </td>
                                        <td className="p-2">
                                            <Input
                                                type="number"
                                                value={usesTolerance ? (constraint.tolerance ?? '') : ''}
                                                placeholder={usesTolerance ? '0.01' : 'N/A'}
                                                onChange={(e) => {
                                                    const raw = e.target.value.trim();
                                                    updateConstraint(
                                                        constraint.id,
                                                        'tolerance',
                                                        raw === '' ? undefined : Number(raw),
                                                    );
                                                }}
                                                step="0.001"
                                                min="0"
                                                disabled={!usesTolerance}
                                                title={usesTolerance ? 'Relative tolerance for equality/constant check' : "Tolerance only applies to '=' and 'Constant' constraints"}
                                                className={`w-20 ${validation?.toleranceError ? 'border-red-500 focus:border-red-500 focus:ring-red-500' : ''}`}
                                                aria-label="Constraint tolerance"
                                                aria-invalid={Boolean(validation?.toleranceError) || undefined}
                                            />
                                        </td>
                                        <td className="p-2">
                                            {result ? (
                                                <div className={`flex items-center gap-2 text-xs ${result.passed ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                                                    <span className={`w-2 h-2 rounded-full ${result.passed ? 'bg-green-500' : 'bg-red-500'}`} />
                                                    {result.passed ? 'Passed' : 'Failed'}
                                                </div>
                                            ) : (
                                                <span className="text-xs text-slate-400">Not verified</span>
                                            )}
                                        </td>
                                        <td className="p-2 text-center">
                                            <button
                                                onClick={() => removeConstraint(constraint.id)}
                                                className="text-red-500 hover:text-red-700 text-sm"
                                                title="Remove constraint"
                                                aria-label="Remove constraint"
                                            >
                                                ✕
                                            </button>
                                        </td>
                                    </tr>
                                );
                                });
                            })()}
                        </tbody>
                    </table>
                </div>
            )}

            {/* Results Summary */}
            {verificationResults.length > 0 && (
                <div className="p-4 bg-slate-50 dark:bg-slate-900/50 dark:bg-slate-800 rounded-md border border-slate-200 dark:border-slate-700 dark:border-slate-700">
                    <h4 className="font-semibold text-sm mb-2">Verification Summary</h4>
                    <div className="flex gap-4 mb-3">
                        <span className="text-green-600 dark:text-green-400 text-sm">
                            ✓ {passedCount} passed
                        </span>
                        <span className="text-red-600 dark:text-red-400 text-sm">
                            ✗ {failedCount} failed
                        </span>
                    </div>
                    {failedCount > 0 && (
                        <div className="space-y-1">
                            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">Failure Details:</p>
                            {verificationResults.filter(r => !r.passed).map(result => (
                                <p key={result.constraintId} className="text-xs text-red-600 dark:text-red-400">
                                    • {result.message}
                                </p>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Empty State */}
            {constraints.length === 0 && observableNames.length > 0 && (
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center text-slate-500 dark:text-slate-400">
                        <p className="text-lg mb-2">No constraints defined</p>
                        <p className="text-sm mb-4">Add constraints to verify model behavior, such as mass conservation.</p>
                        <Button onClick={addConstraint}>+ Add Your First Constraint</Button>
                    </div>
                </div>
            )}

            {/* Validation Errors */}
            {hasValidationErrors && (
                <div
                    role="alert"
                    className="p-3 rounded-md border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-900/20 text-xs text-red-700 dark:text-red-300 space-y-1"
                >
                    <p className="font-semibold">Fix invalid constraint inputs before verifying:</p>
                    {validationErrors.map((msg, idx) => (
                        <p key={idx}>• {msg}</p>
                    ))}
                </div>
            )}

            {/* Run Verification Button */}
            {constraints.length > 0 && (
                <div className="flex flex-wrap items-center justify-end gap-3">
                    {!hasSimulationData && (
                        <p role="status" className="text-xs text-amber-700 dark:text-amber-300">
                            Run a simulation first to verify constraints.
                        </p>
                    )}
                    <Button
                        onClick={runVerification}
                        disabled={!hasSimulationData || hasValidationErrors}
                    >
                        Run Verification
                    </Button>
                </div>
            )}
        </div>
    );
};
