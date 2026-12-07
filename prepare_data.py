"""Process an independently authorized CSV locally; no data is bundled."""
import argparse
import csv
import hashlib
import json
import math
from pathlib import Path


def summarize(source, actual_column=None, prediction_column=None):
    raw = source.read_bytes()
    rows = list(csv.DictReader(raw.decode('utf-8-sig').splitlines()))
    result = {
        'sha256': hashlib.sha256(raw).hexdigest(),
        'rows': len(rows),
        'columns': list(rows[0]) if rows else [],
    }
    if bool(actual_column) != bool(prediction_column):
        raise ValueError('actual and prediction columns must be supplied together')
    if actual_column:
        pairs = [(float(row[actual_column]), float(row[prediction_column])) for row in rows]
        if not pairs or not all(math.isfinite(value) for pair in pairs for value in pair):
            raise ValueError('backtest requires finite paired values')
        result['backtest'] = {
            'count': len(pairs),
            'mae': sum(abs(actual - predicted) for actual, predicted in pairs) / len(pairs),
            'rmse': math.sqrt(sum((actual - predicted) ** 2 for actual, predicted in pairs) / len(pairs)),
        }
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--actual-column')
    parser.add_argument('--prediction-column')
    args = parser.parse_args()
    repository = Path(__file__).resolve().parent
    if args.output.resolve().is_relative_to(repository):
        parser.error('write generated results outside this code repository')
    report = summarize(args.source, args.actual_column, args.prediction_column)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
