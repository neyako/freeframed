Adapted from the [affectUI MIT source](https://github.com/flohoeller/affectui/tree/8a4ce11b8a6c8fc50dccb666955621453f4d3427). See [LICENSE](LICENSE).

- Icon Button, Kbd and Segmented Control use the Clean variants. Styles load once through the root layout because this app uses React 18. Icon Button forwards its ref for Radix triggers.
- Comment Thread and Avatar contribute the message header, timestamp and initials treatment. The review components still own replies, timecodes, permissions and annotations.
