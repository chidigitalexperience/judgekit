import { Link, useParams } from 'react-router';
import { db } from '../firebase';
import { JudgePreview } from '../judge/TaskPage';

/** Chairs: an entry's judge page, for checking what judges will see. Read-only. */
export default function JudgeView() {
  const { id = '' } = useParams();
  return <JudgePreview submissionId={id} store={db} back={<Link to={`/admin/submissions/${id}`}>Back to {id}</Link>} />;
}
