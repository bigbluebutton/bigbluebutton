import React, { Component } from 'react';
import Styled from './styles';

class VolumeSlider extends Component {
  constructor(props) {
    super(props);

    this.state = {
      volume: props.volume,
      muted: props.muted,
    };

    this.handleOnChange = this.handleOnChange.bind(this);
    this.getVolumeIcon = this.getVolumeIcon.bind(this);
    this.setMuted = this.setMuted.bind(this);
  }

  componentDidUpdate(prevProp) {
    const { volume, muted } = this.props;
    const { volume: prevVolume, muted: prevMuted } = prevProp;

    // A new volume or muted value from the parent is only shown here. Passing
    // it back through onVolumeChanged/onMuted would make the parent take a
    // level it set itself (0 while muted or hidden) as the user's choice.
    if (prevVolume !== volume || prevMuted !== muted) {
      this.setState({ volume, muted });
    }
  }

  handleOnChange(volume) {
    const { onVolumeChanged } = this.props;
    onVolumeChanged(volume);

    this.setState({ volume }, () => {
      const { volume: stateVolume, muted } = this.state;
      if (muted && stateVolume > 0) { // unmute if volume was raised during mute
        this.setMuted(false);
      } else if (stateVolume <= 0) { // mute if volume is turned to 0
        this.setMuted(true);
      }
    });
  }

  setMuted(muted) {
    const { onMuted } = this.props;
    this.setState({ muted }, () => onMuted(muted));
  }

  getVolumeIcon() {
    const { muted, volume } = this.state;

    if (muted || volume <= 0) return 'volume_off';

    if (volume <= 0.25) return 'volume_mute';

    if (volume <= 0.75) return 'volume_down';

    return 'volume_up';
  }

  render() {
    const { muted, volume } = this.state;
    const {
      hideVolume,
      muteLabel,
      unmuteLabel,
      volumeLabel,
      muteButtonDataTest,
      volumeSliderDataTest,
    } = this.props;

    if (hideVolume) {
      return null;
    }

    return (
      <Styled.Slider>
        <Styled.Volume
          type="button"
          aria-label={muted ? unmuteLabel : muteLabel}
          data-test={muteButtonDataTest}
          onClick={() => this.setMuted(!muted)}
        >
          <i
            aria-hidden="true"
            className={`icon-bbb-${this.getVolumeIcon()}`}
          />
        </Styled.Volume>
        <Styled.VolumeSlider
          aria-label={volumeLabel}
          data-test={volumeSliderDataTest}
          type="range"
          min={0}
          max={1}
          step={0.02}
          value={muted ? 0 : volume}
          onChange={(e) => this.handleOnChange(e.target.valueAsNumber)}
        />
      </Styled.Slider>
    );
  }
}

export default VolumeSlider;
