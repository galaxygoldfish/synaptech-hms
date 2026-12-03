import { WarningIcon } from './icons'
import { ModalDialog } from '../ModalDialog'
import styles from './AvailabilityShortfallModal.module.css'

/**
 * Shown when a member tries to submit checkout availability that falls short
 * of `meetsMinimumAvailability`. It doesn't let them through — the only way
 * on is to mark more hours.
 */
export function AvailabilityShortfallModal({ onClose }: { onClose: () => void }) {
  return (
    <div className={styles.overlay} onClick={onClose}>
      <ModalDialog className={styles.modal} aria-label="Add more availability" onClose={onClose}>
        <WarningIcon size={36} />
        <p className={styles.title}>
          Are you sure that this is your full availability and not just your preferred time?
        </p>
        
        <button className={styles.ok} onClick={onClose} type="button">
          Add more availability
        </button>
      </ModalDialog>
    </div>
  )
}
